"""Real pgvector test against throwaway Docker containers. No AWS, no cost.

Usage (from the backend root):  python scripts/pgvector_local.py
Needs Docker running and pg8000 (pip install pg8000). Containers are removed at the end, even on failure.
"""
import math
import pathlib
import random
import socket
import subprocess
import sys
import time
import uuid

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src" / "layer" / "python-common" / "python"))

from common.knowledge import VectorRecord  # noqa: E402
from common.knowledge.pgvector_store import PgVectorError, PgVectorStore, make_connect  # noqa: E402

PGVECTOR_IMAGE = "pgvector/pgvector:pg17"
PLAIN_IMAGE = "postgres:17"
PASSWORD = "local-test-password"
DIMS = 1024


def docker_available() -> bool:
    try:
        return subprocess.run(["docker", "info"], capture_output=True, timeout=20).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Container:
    def __init__(self, image: str):
        self.image = image
        self.name = "jedais-pgvector-test-" + uuid.uuid4().hex[:8]
        self.port = _free_port()

    def __enter__(self):
        subprocess.run(
            ["docker", "run", "-d", "--rm", "--name", self.name, "-e", "POSTGRES_PASSWORD=" + PASSWORD,
             "-p", "127.0.0.1:%d:5432" % self.port, self.image],
            check=True, capture_output=True,
        )
        deadline = time.time() + 90
        while time.time() < deadline:
            ready = subprocess.run(["docker", "exec", self.name, "pg_isready", "-U", "postgres"], capture_output=True)
            if ready.returncode == 0:
                time.sleep(2)  # the entrypoint restarts the server once after init
                ready = subprocess.run(["docker", "exec", self.name, "pg_isready", "-U", "postgres"], capture_output=True)
                if ready.returncode == 0:
                    return self
            time.sleep(1)
        raise RuntimeError("Postgres did not become ready in 90 s")

    def __exit__(self, *exc):
        subprocess.run(["docker", "rm", "-f", self.name], capture_output=True)

    def config(self, **overrides) -> dict:
        base = {"host": "127.0.0.1", "port": self.port, "database": "postgres", "user": "postgres",
                "password": PASSWORD, "sslMode": "disable", "timeoutSeconds": 5}
        base.update(overrides)
        return base

    def sql(self, statement: str) -> None:
        subprocess.run(["docker", "exec", self.name, "psql", "-U", "postgres", "-c", statement], check=True, capture_output=True)


def _unit(rng, axis=None):
    v = [rng.gauss(0, 1) for _ in range(DIMS)]
    if axis is not None:
        v = [0.0] * DIMS
        v[axis] = 1.0
    norm = math.sqrt(sum(x * x for x in v))
    return [x / norm for x in v]


def _mix(a, b, weight):
    v = [weight * x + (1 - weight) * y for x, y in zip(a, b)]
    norm = math.sqrt(sum(x * x for x in v))
    return [x / norm for x in v]


def run_checks() -> list[tuple[str, bool, str]]:
    results: list[tuple[str, bool, str]] = []

    def check(name, ok, detail=""):
        results.append((name, bool(ok), detail))

    rng = random.Random(7)
    with Container(PGVECTOR_IMAGE) as pg:
        store = PgVectorStore(make_connect(pg.config()))
        check("fresh pgvector image: extension available but not enabled", store.test_connection()["code"] == "EXTENSION_NOT_ENABLED")
        store.ensure_schema()
        store.ensure_schema()
        report = store.test_connection()
        check("ensure_schema is idempotent and test_connection is ready", report["ok"] and report["details"]["schemaReady"], str(report["details"]))
        check("ping", store.ping())

        a, b, c = _unit(rng, 0), _unit(rng, 1), _unit(rng, 2)
        records = [
            VectorRecord("d1:v1:f1", a, {"text": "El plazo de entrega es de 5 dias habiles", "title": "Entregas", "documentId": "d1", "version": 1, "collection": "ventas", "fragmentId": "f1", "section": "Plazos"}),
            VectorRecord("d1:v1:f2", _mix(a, b, 0.6), {"text": "El costo de envio a regiones es 4990 pesos", "title": "Entregas", "documentId": "d1", "version": 1, "collection": "ventas", "fragmentId": "f2"}),
            VectorRecord("d2:v1:f1", b, {"text": "La garantia cubre 12 meses de uso normal", "title": "Garantia", "documentId": "d2", "version": 1, "collection": "postventa", "fragmentId": "f1"}),
            VectorRecord("d3:v1:f1", c, {"text": "Horario de atencion de lunes a viernes", "title": "Horarios", "documentId": "d3", "version": 1, "collection": "postventa", "fragmentId": "f1"}),
        ]
        store.upsert(records)
        hits = store.query(a, 4)
        check("cosine ordering (exact match first, mix second)", [h.key for h in hits[:2]] == ["d1:v1:f1", "d1:v1:f2"], str([(h.key, round(h.score, 3)) for h in hits]))
        check("score is cosine similarity (1.0 exact, 0.0 orthogonal)", abs(hits[0].score - 1.0) < 1e-4 and abs(hits[-1].score) < 1e-4, str([round(h.score, 3) for h in hits]))
        check("metadata round trips with text", hits[0].metadata.get("text", "").startswith("El plazo"))

        check("filter by collection", {h.key for h in store.query(a, 4, {"collection": "postventa"})} == {"d2:v1:f1", "d3:v1:f1"})
        check("filter by documentId", {h.key for h in store.query(a, 4, {"documentId": "d1"})} == {"d1:v1:f1", "d1:v1:f2"})
        check("filter by a jsonb-only key", {h.key for h in store.query(a, 4, {"section": "Plazos"})} == {"d1:v1:f1"})
        try:
            store.query(a, 4, {"x'; DROP TABLE knowledge_chunks; --": "1"})
            check("filter key injection is rejected", False)
        except ValueError:
            check("filter key injection is rejected", True)
        check("filter value injection is inert", store.query(a, 4, {"collection": "'; DROP TABLE knowledge_chunks; --"}) == [] and store.ping())

        store.upsert([VectorRecord("d1:v1:f1", a, {"text": "El plazo de entrega es de 7 dias habiles", "title": "Entregas", "documentId": "d1", "version": 1, "collection": "ventas", "fragmentId": "f1"})])
        again = store.query(a, 4)
        check("upsert replaces by key (no duplicates, new text)", len(again) == 4 and "7 dias" in again[0].metadata["text"])

        # lexical word whose embedding is unrelated to the query vector: only the full-text leg can find it
        hybrid = store.hybrid_query(c, "garantia", 3)
        keys = [h.key for h in hybrid]
        check("hybrid finds the lexical match and the vector match", "d2:v1:f1" in keys and "d3:v1:f1" in keys, str(keys))
        check("vector-only misses the lexical match at top_k=1", [h.key for h in store.query(c, 1)] == ["d3:v1:f1"])

        store.delete(["d3:v1:f1", "missing-key"])
        check("delete by keys (missing key is ignored)", {h.key for h in store.query(a, 10)} == {"d1:v1:f1", "d1:v1:f2", "d2:v1:f1"})
        check("delete_document returns the number of rows", store.delete_document("d1") == 2)
        check("delete_document leaves other documents", [h.key for h in store.query(a, 10)] == ["d2:v1:f1"])

        try:
            store.upsert([VectorRecord("bad", [0.1, 0.2], {})])
            check("wrong vector dimension is rejected before the database", False)
        except PgVectorError as exc:
            check("wrong vector dimension is rejected before the database", exc.code == "DIMENSION_MISMATCH")

        small = PgVectorStore(make_connect(pg.config()), dimensions=768)
        report = small.test_connection()
        check("table with another dimension is reported", not report["ok"] and report["code"] == "DIMENSION_MISMATCH", report["code"])
        try:
            small.ensure_schema()
            check("ensure_schema refuses a dimension mismatch", False)
        except PgVectorError as exc:
            check("ensure_schema refuses a dimension mismatch", exc.code == "DIMENSION_MISMATCH")

        wrong_password = PgVectorStore(make_connect(pg.config(password="nope")))
        report = wrong_password.test_connection()
        check("wrong password -> AUTH_FAILED without leaking it", report["code"] == "AUTH_FAILED" and "nope" not in str(report), report["code"])
        report = PgVectorStore(make_connect(pg.config(database="missing_db"))).test_connection()
        check("missing database -> DATABASE_NOT_FOUND", report["code"] == "DATABASE_NOT_FOUND", report["code"])
        report = PgVectorStore(make_connect(pg.config(port=_free_port()))).test_connection()
        check("closed port -> CONNECTION_FAILED", report["code"] == "CONNECTION_FAILED", report["code"])
        report = PgVectorStore(make_connect(pg.config(sslMode="require"))).test_connection()
        check("sslMode=require against a server without TLS fails clearly", not report["ok"] and report["code"] in ("SSL_ERROR", "CONNECTION_FAILED"), report["code"])

        pg.sql("CREATE ROLE reader LOGIN PASSWORD 'reader-pass'")
        pg.sql("GRANT CONNECT ON DATABASE postgres TO reader")
        pg.sql("GRANT USAGE ON SCHEMA public TO reader")
        pg.sql("GRANT SELECT ON knowledge_chunks TO reader")
        report = PgVectorStore(make_connect(pg.config(user="reader", password="reader-pass"))).test_connection()
        check("read-only role -> PERMISSION_DENIED", report["code"] == "PERMISSION_DENIED", report["code"])
        try:
            PgVectorStore(make_connect(pg.config(user="reader", password="reader-pass"))).upsert([VectorRecord("k", _unit(rng, 5), {"text": "x"})])
            check("write with a read-only role raises PERMISSION_DENIED", False)
        except PgVectorError as exc:
            check("write with a read-only role raises PERMISSION_DENIED", exc.code == "PERMISSION_DENIED", exc.code)

    with Container(PLAIN_IMAGE) as plain:
        store = PgVectorStore(make_connect(plain.config()))
        report = store.test_connection()
        check("plain postgres without pgvector -> EXTENSION_MISSING", report["code"] == "EXTENSION_MISSING", report["code"])
        try:
            store.ensure_schema()
            check("ensure_schema on plain postgres raises EXTENSION_MISSING", False)
        except PgVectorError as exc:
            check("ensure_schema on plain postgres raises EXTENSION_MISSING", exc.code == "EXTENSION_MISSING", exc.code)

    return results


def main() -> int:
    if not docker_available():
        print("Docker is not available: start Docker Desktop and run again.")
        return 2
    results = run_checks()
    for name, ok, detail in results:
        print(("PASS " if ok else "FAIL ") + name + ("" if ok or not detail else "  -> " + detail))
    failed = [r for r in results if not r[1]]
    print("%d checks, %d passed, %d failed" % (len(results), len(results) - len(failed), len(failed)))
    leftovers = subprocess.run(["docker", "ps", "-a", "--filter", "name=jedais-pgvector-test-", "-q"], capture_output=True, text=True).stdout.split()
    print("leftover containers: %d" % len(leftovers))
    return 1 if failed or leftovers else 0


if __name__ == "__main__":
    sys.exit(main())
