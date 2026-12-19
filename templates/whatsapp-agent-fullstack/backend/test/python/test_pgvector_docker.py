"""Real pgvector against throwaway Docker containers (scripts/pgvector_local.py). Skipped when Docker is unavailable
or when SKIP_DOCKER_TESTS is set; the first run pulls the images.
"""
import importlib.util
import os
import unittest

import test_ws_handler as support

spec = importlib.util.spec_from_file_location("pgvector_local", support.ROOT / "scripts" / "pgvector_local.py")
pgvector_local = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pgvector_local)


@unittest.skipIf(os.environ.get("SKIP_DOCKER_TESTS"), "SKIP_DOCKER_TESTS is set")
@unittest.skipUnless(pgvector_local.docker_available(), "Docker is not running: start Docker Desktop to run the pgvector tests")
class PgVectorDockerTest(unittest.TestCase):
    def test_real_postgres_checks(self):
        try:
            import pg8000  # noqa: F401
        except ImportError:
            self.skipTest("pg8000 is not installed (pip install pg8000)")
        failed = [f"{name}: {detail}" for name, ok, detail in pgvector_local.run_checks() if not ok]
        self.assertEqual(failed, [])


if __name__ == "__main__":
    unittest.main()
