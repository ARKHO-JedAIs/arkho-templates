"""One entry point that builds the configured vector store for a provider."""
import os

from .pgvector_store import (
    DEFAULT_DIMENSIONS,
    DEFAULT_TABLE,
    PgVectorError,
    PgVectorStore,
    load_config_from_secret,
    make_connect,
)
from .store import S3VectorsStore

PROVIDERS = ("s3vectors", "pgvector")


def make_store(provider: str, config: dict):
    """provider 's3vectors': config {bucket, index, client?}.
    provider 'pgvector': config {connect?} or {secret: dict} or {secretArn}, plus optional table, dimensions, secretsClient."""
    if provider == "s3vectors":
        return S3VectorsStore(config["bucket"], config["index"], client=config.get("client"))
    if provider == "pgvector":
        connect = config.get("connect")
        if connect is None:
            secret = config.get("secret")
            if secret is None:
                if not config.get("secretArn"):
                    raise PgVectorError("CONFIG_INVALID", "pgvector needs a secretArn, a secret or a connect factory")
                secret = load_config_from_secret(config["secretArn"], client=config.get("secretsClient"))
            connect = make_connect(secret)
        return PgVectorStore(
            connect, table=config.get("table", DEFAULT_TABLE), dimensions=int(config.get("dimensions", DEFAULT_DIMENSIONS))
        )
    raise ValueError("Unknown vector store provider: " + str(provider))


def make_store_from_env(env=None):
    env = os.environ if env is None else env
    provider = env.get("RAG_PROVIDER", "")
    if provider == "s3vectors":
        return make_store(provider, {"bucket": env["RAG_VECTOR_BUCKET"], "index": env["RAG_VECTOR_INDEX"]})
    if provider == "pgvector":
        return make_store(
            provider,
            {
                "secretArn": env.get("RAG_PGVECTOR_SECRET_ARN", ""),
                "table": env.get("RAG_PGVECTOR_TABLE", DEFAULT_TABLE),
                "dimensions": env.get("RAG_EMBEDDING_DIMENSIONS", DEFAULT_DIMENSIONS),
            },
        )
    raise ValueError("RAG_PROVIDER must be s3vectors or pgvector")
