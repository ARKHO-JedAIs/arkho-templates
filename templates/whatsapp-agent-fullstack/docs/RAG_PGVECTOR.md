# RAG with pgvector

pgvector is the alternative to the default S3 Vectors store. The code is ready and tested against a real
Postgres in Docker (`python scripts/pgvector_local.py`); it is wired into the stack (`RAG_PROVIDER=pgvector`, see "Wiring status"). Not yet verified from a real Lambda against a real database.

## What the Postgres must have

- Postgres 12 or newer (generated columns), with the `vector` extension available (pgvector 0.5+ for HNSW; RDS, Aurora, Supabase, Neon and the `pgvector/pgvector` image have it).
- A database user that can `CREATE EXTENSION vector` once (on RDS: `rds_superuser` or the database owner), or an admin who runs it. After the first `ensure_schema()` the runtime user needs only:
  `GRANT CONNECT ON DATABASE <db>; GRANT USAGE ON SCHEMA public; GRANT SELECT, INSERT, UPDATE, DELETE ON knowledge_chunks;`
  (`ensure_schema` needs CREATE on the schema; run it with the admin user, then switch the secret to the runtime user).
- TLS enabled on the server. The default `sslMode` is `require`; use `verify-full` in production (the server certificate must be verifiable from the Lambda: bundle the RDS CA).
- Embedding dimension fixed per table (1024 for Titan v2). Changing the model means a new table (`table` option) and a re-index; the store refuses a mismatch.

## Secret format (AWS Secrets Manager, JSON)

```json
{"host": "...", "port": 5432, "database": "...", "user": "...", "password": "...", "sslMode": "require"}
```

`sslMode`: `require` (encrypts, does not verify the certificate), `verify-full`, or `disable` (local tests only). Never put the password in env vars or in the repo.

## Table

`knowledge_chunks`: `key` (pk), `embedding vector(1024)` with an HNSW cosine index, `document_id`, `version`, `collection`, `document_title`, `section`, `fragment_id`, `content`, `metadata jsonb` (the full metadata, so a hit returns the same keys as S3 Vectors), `tsv` (generated, `'simple'` config, GIN index). Score is cosine similarity (`1 - distance`), the same scale as S3 Vectors. `hybrid_query` merges vector and full-text candidates with weights 0.7 / 0.3.

## Network: do not create a VPC by default

Templates create no VPC (VPC and NAT cost money). Two supported setups:

1. Public endpoint with TLS, user and password (tests, small projects). Restrict the server by security group or allow-list; never leave `0.0.0.0/0` open in production. Lambdas stay outside a VPC.
2. Bring your own VPC (production): the knowledge Lambdas run in private subnets of the VPC where the database lives. Then they lose direct internet, so the VPC needs either a NAT gateway or interface/gateway endpoints for: Bedrock Runtime, Secrets Manager, S3 (gateway), DynamoDB (gateway), SQS, CloudWatch Logs. The database security group must accept the Lambdas' security group on 5432. Optional props to add: `vpcId`, `subnetIds`, `securityGroupIds`.

A later option is Aurora with the Data API (HTTP, no VPC attachment for the Lambda); it would be a new store class behind the same interface.

## Wiring status

Done in the test project (CDK synth and unit tests; NOT run from a deployed Lambda against a real Postgres):

- `RAG_PROVIDER=pgvector` plus `RAG_PGVECTOR_SECRET_ARN` (required, the stack never creates the database or the secret). With pgvector no S3 Vectors bucket or index is created. Optional `RAG_VPC_ID`, `RAG_SUBNET_IDS`, `RAG_SECURITY_GROUP_IDS` join an existing VPC (no VPC or NAT is ever created).
- IAM: knowledge-search and the worker get `secretsmanager:GetSecretValue` on that secret only; knowledge-admin also gets `PutSecretValue` (the tab saves the connection there).
- pg8000 (with scramp, asn1crypto, dateutil) is vendored in the python-common layer (2.2 MB total).
- knowledge-search, knowledge-admin and the worker use `make_store_from_env()`; the table is created on first use or when the connection is saved; `/store`, `/store/test` and `PUT /store` work for pgvector (see RAG_API.md).
- Open: real TLS handshake, `verify-full` with the RDS CA bundle, and running from a Lambda inside a VPC with endpoints.

## Original wiring list (done, kept for reference)

1. `RAG_PROVIDER=pgvector` accepted by `env-config.ts` and `RAG_PGVECTOR_SECRET_ARN` (plus optional `RAG_PGVECTOR_TABLE`).
2. IAM `secretsmanager:GetSecretValue` scoped to that one secret, for knowledge-search and knowledge-admin; optional VPC props for those Lambdas.
3. Vendor pg8000 (pure Python, about 4 MB with scramp, asn1crypto, dateutil) into the python-common layer: `pip install --target backend/src/layer/python-common/python --upgrade pg8000`.
4. knowledge-search and knowledge-admin call `make_store_from_env()` instead of `build_store()`; the admin "test connection" action calls `PgVectorStore.test_connection()` (returns `ok`, a stable `code`, `message`, `details`, `steps`; never raises, never echoes credentials) and a "create table" action calls `ensure_schema()`.
5. S3 Vectors has no delete-by-document: the admin deletes by keys listed from DynamoDB. pgvector also offers `delete_document(document_id, version=None)`.

`test_connection` codes: `OK`, `CONNECTION_FAILED`, `AUTH_FAILED`, `DATABASE_NOT_FOUND`, `SSL_ERROR`, `UNSUPPORTED_VERSION`, `EXTENSION_NOT_ENABLED`, `EXTENSION_MISSING`, `PERMISSION_DENIED`, `DIMENSION_MISMATCH`, `CONFIG_INVALID`, `DATABASE_ERROR`.

## Run the local test

```bash
pip install pg8000
python scripts/pgvector_local.py        # starts pgvector/pgvector:pg17 and postgres:17, removes them at the end
python -m unittest discover -s test/python   # includes the Docker test (skips without Docker; SKIP_DOCKER_TESTS=1 to skip)
```
