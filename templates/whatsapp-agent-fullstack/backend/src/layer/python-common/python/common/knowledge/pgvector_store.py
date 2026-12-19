"""pgvector vector store over plain Postgres, through the pure-Python pg8000 driver.

The connection comes from an injectable factory so tests need no database. One short-lived connection is
opened per operation: it suits Lambda and avoids holding sockets across freezes.
"""
import json
import re
import ssl
import time

from .store import Hit, VectorRecord

DEFAULT_TABLE = "knowledge_chunks"
DEFAULT_DIMENSIONS = 1024
UPSERT_BATCH = 200
MIN_SERVER_VERSION = 120000
PROBE_KEY = "__connection_test__"

_IDENT = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")
_META_KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")

# Metadata keys that have their own indexed column; any other filter key reads the jsonb document.
_COLUMN_FILTERS = {
    "collection": "collection",
    "documentId": "document_id",
    "document_id": "document_id",
    "fragmentId": "fragment_id",
}

SSL_MODES = ("disable", "require", "verify-full")


class PgVectorError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def vector_literal(vector) -> str:
    return "[" + ",".join(repr(float(x)) for x in vector) + "]"


def _sqlstate(exc) -> str | None:
    arg = exc.args[0] if getattr(exc, "args", None) else None
    if isinstance(arg, dict):
        return arg.get("C")
    return getattr(exc, "sqlstate", None)


def _db_message(exc) -> str:
    arg = exc.args[0] if getattr(exc, "args", None) else None
    if isinstance(arg, dict):
        return str(arg.get("M", ""))
    return str(exc)


def classify_error(exc) -> PgVectorError:
    """Maps a driver exception to a stable code and a message that never echoes credentials."""
    if isinstance(exc, PgVectorError):
        return exc
    state = _sqlstate(exc)
    text = _db_message(exc)
    lowered = text.lower()
    if state in ("28P01", "28000"):
        return PgVectorError("AUTH_FAILED", "The database rejected the user or password")
    if state == "3D000":
        return PgVectorError("DATABASE_NOT_FOUND", "The database does not exist")
    if state == "42501":
        return PgVectorError("PERMISSION_DENIED", "The database user lacks a required privilege")
    if state in ("58P01", "0A000") or ("extension" in lowered and "vector" in lowered):
        return PgVectorError("EXTENSION_MISSING", "The pgvector extension is not available on this server")
    if "ssl" in lowered or "tls" in lowered:
        return PgVectorError("SSL_ERROR", "The server did not accept the required encrypted connection")
    if state is None and isinstance(exc, (OSError, TimeoutError)):
        return PgVectorError("CONNECTION_FAILED", "Could not reach the database server")
    if state is None and exc.__class__.__name__ in ("InterfaceError", "ConnectionRefusedError"):
        return PgVectorError("CONNECTION_FAILED", "Could not reach the database server")
    return PgVectorError("DATABASE_ERROR", "The database returned an error (" + (state or "no state") + ")")


def ssl_context_for(mode: str):
    if mode == "disable":
        return None
    context = ssl.create_default_context()
    if mode == "require":
        # "require" encrypts without verifying the server certificate, like libpq: use verify-full in production
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    return context


def make_connect(config: dict):
    """Builds a zero-argument connection factory from a secret-shaped dict (host, port, database, user, password, sslMode)."""
    mode = config.get("sslMode", "require")
    if mode not in SSL_MODES:
        raise PgVectorError("CONFIG_INVALID", "sslMode must be one of " + ", ".join(SSL_MODES))
    for field in ("host", "database", "user", "password"):
        if not config.get(field):
            raise PgVectorError("CONFIG_INVALID", "The database secret is missing '" + field + "'")
    port = int(config.get("port") or 5432)

    def connect():
        import pg8000.dbapi

        return pg8000.dbapi.connect(
            user=config["user"],
            password=config["password"],
            host=config["host"],
            port=port,
            database=config["database"],
            ssl_context=ssl_context_for(mode),
            timeout=int(config.get("timeoutSeconds") or 10),
        )

    return connect


def load_config_from_secret(secret_arn: str, client=None) -> dict:
    if client is None:
        import boto3

        client = boto3.client("secretsmanager")
    try:
        raw = client.get_secret_value(SecretId=secret_arn)["SecretString"]
        config = json.loads(raw)
    except (KeyError, ValueError) as exc:
        raise PgVectorError("CONFIG_INVALID", "The database secret is not valid JSON") from exc
    if not isinstance(config, dict):
        raise PgVectorError("CONFIG_INVALID", "The database secret is not a JSON object")
    return config


def _filter_sql(filter: dict | None) -> tuple[str, list]:
    if not filter:
        return "", []
    clauses, params = [], []
    for key, value in filter.items():
        if not _META_KEY.match(str(key)):
            raise ValueError("Invalid filter key")
        values = list(value) if isinstance(value, (list, tuple, set)) else [value]
        if not values:
            raise ValueError("Empty filter value")
        column = _COLUMN_FILTERS.get(key)
        if column:
            clauses.append(column + " = ANY(%s)")
            params.append([str(v) for v in values])
        else:
            clauses.append("metadata->>%s = ANY(%s)")
            params.extend([key, [str(v) for v in values]])
    return " AND " + " AND ".join(clauses), params


class PgVectorStore:
    def __init__(self, connect, table: str = DEFAULT_TABLE, dimensions: int = DEFAULT_DIMENSIONS):
        if not _IDENT.match(table):
            raise ValueError("Invalid table name")
        self._connect = connect
        self.table = table
        self.dimensions = dimensions

    def _check_vector(self, vector) -> None:
        if len(vector) != self.dimensions:
            raise PgVectorError(
                "DIMENSION_MISMATCH", "Expected a vector of " + str(self.dimensions) + " dimensions, got " + str(len(vector))
            )

    def _run(self, work):
        try:
            conn = self._connect()
        except Exception as exc:
            raise classify_error(exc) from exc
        try:
            result = work(conn.cursor())
            conn.commit()
            return result
        except PgVectorError:
            self._rollback(conn)
            raise
        except Exception as exc:
            self._rollback(conn)
            raise classify_error(exc) from exc
        finally:
            try:
                conn.close()
            except Exception:
                pass

    @staticmethod
    def _rollback(conn) -> None:
        try:
            conn.rollback()
        except Exception:
            pass

    def ensure_schema(self) -> None:
        def work(cur):
            cur.execute("CREATE EXTENSION IF NOT EXISTS vector")
            cur.execute(
                "CREATE TABLE IF NOT EXISTS {t} ("
                "key text PRIMARY KEY, "
                "embedding vector({d}) NOT NULL, "
                "document_id text, version integer, collection text, document_title text, section text, fragment_id text, "
                "content text NOT NULL DEFAULT '', "
                "metadata jsonb NOT NULL DEFAULT '{{}}'::jsonb, "
                "created_at timestamptz NOT NULL DEFAULT now(), "
                "tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED)".format(t=self.table, d=self.dimensions)
            )
            declared = self._declared_dimensions(cur)
            if declared is not None and declared != self.dimensions:
                raise PgVectorError(
                    "DIMENSION_MISMATCH", "The table has " + str(declared) + " dimensions, expected " + str(self.dimensions)
                )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS {t}_embedding_hnsw ON {t} USING hnsw (embedding vector_cosine_ops) "
                "WITH (m = 16, ef_construction = 64)".format(t=self.table)
            )
            cur.execute("CREATE INDEX IF NOT EXISTS {t}_tsv_gin ON {t} USING gin (tsv)".format(t=self.table))
            cur.execute("CREATE INDEX IF NOT EXISTS {t}_document_idx ON {t} (document_id)".format(t=self.table))
            cur.execute("CREATE INDEX IF NOT EXISTS {t}_collection_idx ON {t} (collection)".format(t=self.table))

        self._run(work)

    def _declared_dimensions(self, cur) -> int | None:
        cur.execute(
            "SELECT atttypmod FROM pg_attribute WHERE attrelid = to_regclass(%s) AND attname = 'embedding'", [self.table]
        )
        row = cur.fetchone()
        if not row or row[0] is None or row[0] < 0:
            return None
        return int(row[0])

    def upsert(self, records: list[VectorRecord]) -> None:
        for record in records:
            self._check_vector(record.vector)

        sql = (
            "INSERT INTO {t} (key, embedding, document_id, version, collection, document_title, section, fragment_id, "
            "content, metadata) VALUES (%s, %s::vector, %s, %s, %s, %s, %s, %s, %s, %s::jsonb) "
            "ON CONFLICT (key) DO UPDATE SET embedding = EXCLUDED.embedding, document_id = EXCLUDED.document_id, "
            "version = EXCLUDED.version, collection = EXCLUDED.collection, document_title = EXCLUDED.document_title, "
            "section = EXCLUDED.section, fragment_id = EXCLUDED.fragment_id, content = EXCLUDED.content, "
            "metadata = EXCLUDED.metadata"
        ).format(t=self.table)

        def work(cur):
            for start in range(0, len(records), UPSERT_BATCH):
                for r in records[start : start + UPSERT_BATCH]:
                    m = r.metadata or {}
                    version = m.get("version")
                    cur.execute(
                        sql,
                        [
                            r.key,
                            vector_literal(r.vector),
                            _text_or_none(m.get("documentId")),
                            int(version) if str(version).isdigit() else None,
                            _text_or_none(m.get("collection")),
                            _text_or_none(m.get("documentTitle") or m.get("title")),
                            _text_or_none(m.get("section")),
                            _text_or_none(m.get("fragmentId")),
                            str(m.get("text") or ""),
                            json.dumps(m, ensure_ascii=False),
                        ],
                    )

        if records:
            self._run(work)

    def delete(self, keys: list[str]) -> None:
        if not keys:
            return
        self._run(lambda cur: cur.execute("DELETE FROM {t} WHERE key = ANY(%s)".format(t=self.table), [list(keys)]))

    def delete_document(self, document_id: str, version: int | None = None) -> int:
        def work(cur):
            if version is None:
                cur.execute("DELETE FROM {t} WHERE document_id = %s".format(t=self.table), [document_id])
            else:
                cur.execute("DELETE FROM {t} WHERE document_id = %s AND version = %s".format(t=self.table), [document_id, version])
            return cur.rowcount

        return self._run(work)

    def query(self, vector: list[float], top_k: int, filter: dict | None = None) -> list[Hit]:
        self._check_vector(vector)
        where, params = _filter_sql(filter)
        sql = (
            "SELECT key, metadata, 1 - (embedding <=> %s::vector) AS score FROM {t} WHERE TRUE{w} "
            "ORDER BY embedding <=> %s::vector LIMIT %s"
        ).format(t=self.table, w=where)
        literal = vector_literal(vector)

        def work(cur):
            self._tune(cur, top_k)
            cur.execute(sql, [literal, *params, literal, int(top_k)])
            return [Hit(key=row[0], score=float(row[2]), metadata=_as_dict(row[1])) for row in cur.fetchall()]

        return self._run(work)

    def hybrid_query(
        self, vector: list[float], text: str, top_k: int, filter: dict | None = None, vector_weight: float = 0.7
    ) -> list[Hit]:
        """Vector candidates plus full-text candidates, merged by a weighted score (cosine similarity and normalized ts_rank)."""
        self._check_vector(vector)
        where, params = _filter_sql(filter)
        literal = vector_literal(vector)
        pool = max(int(top_k) * 4, 20)
        select = (
            "SELECT key, metadata, 1 - (embedding <=> %s::vector) AS vscore, "
            "ts_rank(tsv, plainto_tsquery('simple', %s), 32) AS tscore FROM {t} WHERE {cond}{w} "
        ).format(t=self.table, w=where, cond="{cond}")
        by_vector = select.format(cond="TRUE") + "ORDER BY embedding <=> %s::vector LIMIT %s"
        by_text = select.format(cond="tsv @@ plainto_tsquery('simple', %s)") + "ORDER BY tscore DESC LIMIT %s"

        def work(cur):
            self._tune(cur, pool)
            cur.execute(by_vector, [literal, text, *params, literal, pool])
            rows = cur.fetchall()
            cur.execute(by_text, [literal, text, text, *params, pool])
            rows += cur.fetchall()
            merged = {}
            for key, metadata, vscore, tscore in rows:
                merged[key] = (metadata, float(vscore), float(tscore))
            hits = [
                Hit(key=k, score=vector_weight * v + (1 - vector_weight) * t, metadata=_as_dict(m))
                for k, (m, v, t) in merged.items()
            ]
            hits.sort(key=lambda h: h.score, reverse=True)
            return hits[: int(top_k)]

        return self._run(work)

    @staticmethod
    def _tune(cur, wanted: int) -> None:
        cur.execute("SELECT set_config('hnsw.ef_search', %s, true)", [str(min(max(int(wanted) * 4, 40), 1000))])

    def ping(self) -> bool:
        try:
            self._run(lambda cur: cur.execute("SELECT 1"))
            return True
        except PgVectorError:
            return False

    def test_connection(self) -> dict:
        """Read-only diagnosis: it never leaves a row or an object behind. Returns a stable code, never raises."""
        started = time.monotonic()
        steps = []
        details = {"schemaReady": False, "dimensions": self.dimensions}

        def finish(ok, code, message):
            details["latencyMs"] = int((time.monotonic() - started) * 1000)
            return {"ok": ok, "code": code, "message": message, "details": details, "steps": steps}

        try:
            conn = self._connect()
        except Exception as exc:
            err = classify_error(exc)
            steps.append({"name": "connect", "ok": False, "code": err.code})
            return finish(False, err.code, err.message)
        steps.append({"name": "connect", "ok": True})

        try:
            cur = conn.cursor()
            cur.execute("SHOW server_version_num")
            version_num = int(cur.fetchone()[0])
            details["serverVersion"] = version_num
            if version_num < MIN_SERVER_VERSION:
                steps.append({"name": "version", "ok": False, "code": "UNSUPPORTED_VERSION"})
                return finish(False, "UNSUPPORTED_VERSION", "Postgres 12 or newer is required")
            steps.append({"name": "version", "ok": True})

            cur.execute("SELECT extversion FROM pg_extension WHERE extname = 'vector'")
            row = cur.fetchone()
            if row:
                details["extensionVersion"] = row[0]
            else:
                cur.execute("SELECT 1 FROM pg_available_extensions WHERE name = 'vector'")
                code = "EXTENSION_NOT_ENABLED" if cur.fetchone() else "EXTENSION_MISSING"
                steps.append({"name": "extension", "ok": False, "code": code})
                message = (
                    "The pgvector extension is available but not enabled: run CREATE EXTENSION vector"
                    if code == "EXTENSION_NOT_ENABLED"
                    else "The pgvector extension is not installed on this server"
                )
                return finish(False, code, message)
            steps.append({"name": "extension", "ok": True})

            cur.execute("SELECT to_regclass(%s)", [self.table])
            if cur.fetchone()[0] is None:
                cur.execute("SELECT has_schema_privilege(current_user, current_schema(), 'CREATE')")
                can_create = bool(cur.fetchone()[0])
                steps.append({"name": "table", "ok": can_create, "code": None if can_create else "PERMISSION_DENIED"})
                if not can_create:
                    return finish(False, "PERMISSION_DENIED", "The user cannot create the knowledge table in this schema")
                return finish(True, "OK", "Connection works; the knowledge table has not been created yet")

            declared = self._declared_dimensions(cur)
            if declared is not None and declared != self.dimensions:
                steps.append({"name": "table", "ok": False, "code": "DIMENSION_MISMATCH"})
                return finish(
                    False, "DIMENSION_MISMATCH", "The table has " + str(declared) + " dimensions, expected " + str(self.dimensions)
                )
            steps.append({"name": "table", "ok": True})

            cur.execute(
                "SELECT bool_and(has_table_privilege(current_user, %s, p)) "
                "FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p",
                [self.table],
            )
            if not cur.fetchone()[0]:
                steps.append({"name": "privileges", "ok": False, "code": "PERMISSION_DENIED"})
                return finish(False, "PERMISSION_DENIED", "The user lacks SELECT, INSERT, UPDATE or DELETE on the knowledge table")
            steps.append({"name": "privileges", "ok": True})
            details["schemaReady"] = True
            return finish(True, "OK", "Connection works and the knowledge table is ready")
        except Exception as exc:
            err = classify_error(exc)
            steps.append({"name": "check", "ok": False, "code": err.code})
            return finish(False, err.code, err.message)
        finally:
            try:
                conn.rollback()
                conn.close()
            except Exception:
                pass


def _text_or_none(value):
    return None if value is None else str(value)


def _as_dict(value) -> dict:
    if isinstance(value, dict):
        return value
    if isinstance(value, (str, bytes)):
        return json.loads(value)
    return {}
