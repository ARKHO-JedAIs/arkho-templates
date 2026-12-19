"""The pgvector store and the store factory with a fake connection: no database, no AWS.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import json
import unittest

import test_ws_handler as support  # noqa: F401  (puts the python-common layer on sys.path)
from common.knowledge import S3VectorsStore, VectorRecord
from common.knowledge.factory import make_store, make_store_from_env
from common.knowledge.pgvector_store import (
    PgVectorError,
    PgVectorStore,
    classify_error,
    load_config_from_secret,
    make_connect,
    ssl_context_for,
    vector_literal,
)

DIMS = 4


class DbError(Exception):
    pass


class FakeCursor:
    def __init__(self, conn):
        self.conn = conn
        self.rowcount = 0
        self._rows = []

    def execute(self, sql, params=None):
        self.conn.calls.append((sql, list(params or [])))
        if self.conn.fail_on and self.conn.fail_on in sql:
            raise self.conn.error
        self._rows = list(self.conn.responses.pop(0)) if self.conn.responses else []

    def fetchall(self):
        return self._rows

    def fetchone(self):
        return self._rows[0] if self._rows else None


class FakeConn:
    def __init__(self, responses=None, fail_on=None, error=None):
        self.calls, self.responses = [], list(responses or [])
        self.fail_on, self.error = fail_on, error
        self.commits = self.rollbacks = 0
        self.closed = False

    def cursor(self):
        return FakeCursor(self)

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def close(self):
        self.closed = True


def store_for(conn, **kw):
    return PgVectorStore(lambda: conn, dimensions=DIMS, **kw)


def record(key="k1", **meta):
    return VectorRecord(key, [0.1, 0.2, 0.3, 0.4], {"text": "hello", **meta})


class PgVectorStoreTest(unittest.TestCase):
    def test_upsert_parameterises_everything_and_maps_columns(self):
        conn = FakeConn()
        store_for(conn).upsert([record(documentId="d1", version=2, collection="c", documentTitle="T", section="S", fragmentId="f")])
        sql, params = conn.calls[0]
        self.assertIn("ON CONFLICT (key) DO UPDATE", sql)
        self.assertNotIn("hello", sql)
        self.assertEqual(params[0], "k1")
        self.assertEqual(params[1], "[0.1,0.2,0.3,0.4]")
        self.assertEqual(params[2:9], ["d1", 2, "c", "T", "S", "f", "hello"])
        self.assertEqual(json.loads(params[9])["text"], "hello")
        self.assertEqual((conn.commits, conn.closed), (1, True))

    def test_upsert_rejects_wrong_dimension_before_connecting(self):
        opened = []
        store = PgVectorStore(lambda: opened.append(1), dimensions=DIMS)
        with self.assertRaises(PgVectorError) as ctx:
            store.upsert([VectorRecord("k", [1.0], {})])
        self.assertEqual(ctx.exception.code, "DIMENSION_MISMATCH")
        self.assertEqual(opened, [])

    def test_empty_upsert_and_delete_do_not_connect(self):
        opened = []
        store = PgVectorStore(lambda: opened.append(1), dimensions=DIMS)
        store.upsert([])
        store.delete([])
        self.assertEqual(opened, [])

    def test_query_builds_filter_with_parameters_only(self):
        conn = FakeConn(responses=[[], [("k1", {"text": "a"}, 0.9)]])
        hits = store_for(conn).query([1, 0, 0, 0], 3, {"collection": "ventas", "section": ["a", "b"]})
        sql, params = conn.calls[1]
        self.assertIn("collection = ANY(%s)", sql)
        self.assertIn("metadata->>%s = ANY(%s)", sql)
        self.assertNotIn("ventas", sql)
        self.assertEqual(params[1:4], [["ventas"], "section", ["a", "b"]])
        self.assertEqual((hits[0].key, hits[0].score, hits[0].metadata), ("k1", 0.9, {"text": "a"}))

    def test_metadata_returned_as_json_string_is_decoded(self):
        conn = FakeConn(responses=[[], [("k", '{"text": "x"}', 0.5)]])
        self.assertEqual(store_for(conn).query([1, 0, 0, 0], 1)[0].metadata, {"text": "x"})

    def test_filter_key_injection_is_rejected(self):
        for bad in ("a'; DROP TABLE x; --", "a b", "", "1a"):
            with self.assertRaises(ValueError):
                store_for(FakeConn()).query([1, 0, 0, 0], 1, {bad: "v"})

    def test_table_name_is_validated(self):
        for bad in ("x; drop", "Upper", "a-b", ""):
            with self.assertRaises(ValueError):
                PgVectorStore(lambda: None, table=bad)

    def test_hybrid_merges_both_legs_and_weights_scores(self):
        vec_rows = [("a", {"text": "A"}, 0.9, 0.0), ("b", {"text": "B"}, 0.5, 0.0)]
        txt_rows = [("b", {"text": "B"}, 0.5, 0.8), ("c", {"text": "C"}, 0.1, 0.9)]
        conn = FakeConn(responses=[[], vec_rows, txt_rows])
        hits = store_for(conn).hybrid_query([1, 0, 0, 0], "word", 2)
        self.assertEqual([h.key for h in hits], ["a", "b"])
        self.assertAlmostEqual(hits[0].score, 0.7 * 0.9)
        self.assertAlmostEqual(hits[1].score, 0.7 * 0.5 + 0.3 * 0.8)
        self.assertIn("plainto_tsquery('simple'", conn.calls[2][0])
        self.assertNotIn("word", conn.calls[1][0])

    def test_delete_and_delete_document(self):
        conn = FakeConn()
        store = store_for(conn)
        store.delete(["a", "b"])
        self.assertEqual(conn.calls[0][1], [["a", "b"]])
        store.delete_document("d1", 3)
        self.assertEqual(conn.calls[1][1], ["d1", 3])

    def test_ensure_schema_statements(self):
        conn = FakeConn(responses=[[], [], [(DIMS,)]])
        store_for(conn).ensure_schema()
        text = " ".join(c[0] for c in conn.calls)
        for expected in ("CREATE EXTENSION IF NOT EXISTS vector", "vector(4)", "USING hnsw", "vector_cosine_ops", "USING gin", "GENERATED ALWAYS"):
            self.assertIn(expected, text)

    def test_ensure_schema_detects_dimension_mismatch(self):
        conn = FakeConn(responses=[[], [], [(768,)]])
        with self.assertRaises(PgVectorError) as ctx:
            store_for(conn).ensure_schema()
        self.assertEqual(ctx.exception.code, "DIMENSION_MISMATCH")
        self.assertEqual(conn.rollbacks, 1)

    def test_errors_are_classified(self):
        cases = [
            ({"C": "28P01", "M": "password authentication failed for user x"}, "AUTH_FAILED"),
            ({"C": "3D000", "M": "database does not exist"}, "DATABASE_NOT_FOUND"),
            ({"C": "42501", "M": "permission denied"}, "PERMISSION_DENIED"),
            ({"C": "0A000", "M": "extension \"vector\" is not available"}, "EXTENSION_MISSING"),
            ({"C": "XX000", "M": "boom"}, "DATABASE_ERROR"),
        ]
        for arg, code in cases:
            self.assertEqual(classify_error(DbError(arg)).code, code)
        self.assertEqual(classify_error(ConnectionRefusedError()).code, "CONNECTION_FAILED")

    def test_error_message_never_echoes_database_text(self):
        err = classify_error(DbError({"C": "28P01", "M": "password authentication failed for user admin pw=secret123"}))
        self.assertNotIn("secret123", err.message)

    def test_connect_failure_is_a_pgvector_error(self):
        def boom():
            raise ConnectionRefusedError("refused")

        with self.assertRaises(PgVectorError) as ctx:
            PgVectorStore(boom, dimensions=DIMS).delete(["a"])
        self.assertEqual(ctx.exception.code, "CONNECTION_FAILED")

    def test_ping(self):
        self.assertTrue(store_for(FakeConn()).ping())
        self.assertFalse(store_for(FakeConn(fail_on="SELECT 1", error=DbError({"C": "XX000", "M": "x"}))).ping())

    def test_test_connection_ready(self):
        conn = FakeConn(responses=[[("170000",)], [("0.8.0",)], [("knowledge_chunks",)], [(DIMS,)], [(True,)]])
        report = store_for(conn).test_connection()
        self.assertTrue(report["ok"])
        self.assertTrue(report["details"]["schemaReady"])
        self.assertEqual(report["details"]["extensionVersion"], "0.8.0")
        self.assertTrue(conn.closed)

    def test_test_connection_extension_states(self):
        enabled = FakeConn(responses=[[("170000",)], [], [(1,)]])
        self.assertEqual(store_for(enabled).test_connection()["code"], "EXTENSION_NOT_ENABLED")
        missing = FakeConn(responses=[[("170000",)], [], []])
        self.assertEqual(store_for(missing).test_connection()["code"], "EXTENSION_MISSING")

    def test_test_connection_old_server(self):
        self.assertEqual(store_for(FakeConn(responses=[[("110000",)]])).test_connection()["code"], "UNSUPPORTED_VERSION")

    def test_test_connection_never_raises_on_connect_error(self):
        def boom():
            raise DbError({"C": "28P01", "M": "bad"})

        report = PgVectorStore(boom, dimensions=DIMS).test_connection()
        self.assertEqual((report["ok"], report["code"]), (False, "AUTH_FAILED"))

    def test_test_connection_table_missing_checks_create_privilege(self):
        conn = FakeConn(responses=[[("170000",)], [("0.8.0",)], [(None,)], [(False,)]])
        self.assertEqual(store_for(conn).test_connection()["code"], "PERMISSION_DENIED")
        conn = FakeConn(responses=[[("170000",)], [("0.8.0",)], [(None,)], [(True,)]])
        report = store_for(conn).test_connection()
        self.assertTrue(report["ok"] and not report["details"]["schemaReady"])


class ConfigAndFactoryTest(unittest.TestCase):
    SECRET = {"host": "h", "port": 5432, "database": "d", "user": "u", "password": "p", "sslMode": "require"}

    def test_vector_literal(self):
        self.assertEqual(vector_literal([1, 0.5]), "[1.0,0.5]")

    def test_ssl_modes(self):
        self.assertIsNone(ssl_context_for("disable"))
        import ssl

        self.assertEqual(ssl_context_for("require").verify_mode, ssl.CERT_NONE)
        self.assertEqual(ssl_context_for("verify-full").verify_mode, ssl.CERT_REQUIRED)

    def test_make_connect_validates_the_secret(self):
        for bad in ({**self.SECRET, "sslMode": "prefer"}, {k: v for k, v in self.SECRET.items() if k != "password"}):
            with self.assertRaises(PgVectorError) as ctx:
                make_connect(bad)
            self.assertEqual(ctx.exception.code, "CONFIG_INVALID")

    def test_ssl_defaults_to_require(self):
        make_connect({k: v for k, v in self.SECRET.items() if k != "sslMode"})

    def test_load_config_from_secret(self):
        class Client:
            def get_secret_value(self, SecretId):
                self.asked = SecretId
                return {"SecretString": json.dumps(ConfigAndFactoryTest.SECRET)}

        client = Client()
        self.assertEqual(load_config_from_secret("arn:x", client)["host"], "h")
        self.assertEqual(client.asked, "arn:x")

    def test_load_config_rejects_bad_json(self):
        class Client:
            def get_secret_value(self, SecretId):
                return {"SecretString": "not json"}

        with self.assertRaises(PgVectorError):
            load_config_from_secret("arn:x", Client())

    def test_make_store_providers(self):
        self.assertIsInstance(make_store("s3vectors", {"bucket": "b", "index": "i", "client": object()}), S3VectorsStore)
        store = make_store("pgvector", {"secret": self.SECRET, "dimensions": 8, "table": "t1"})
        self.assertEqual((store.dimensions, store.table), (8, "t1"))
        injected = make_store("pgvector", {"connect": lambda: None})
        self.assertEqual(injected.table, "knowledge_chunks")

    def test_make_store_errors(self):
        with self.assertRaises(PgVectorError):
            make_store("pgvector", {})
        with self.assertRaises(ValueError):
            make_store("faiss", {})

    def test_make_store_from_env(self):
        self.assertIsInstance(
            make_store_from_env({"RAG_PROVIDER": "s3vectors", "RAG_VECTOR_BUCKET": "b", "RAG_VECTOR_INDEX": "i"}), S3VectorsStore
        )
        with self.assertRaises(PgVectorError):
            make_store_from_env({"RAG_PROVIDER": "pgvector"})
        with self.assertRaises(ValueError):
            make_store_from_env({"RAG_PROVIDER": "none"})


if __name__ == "__main__":
    unittest.main()
