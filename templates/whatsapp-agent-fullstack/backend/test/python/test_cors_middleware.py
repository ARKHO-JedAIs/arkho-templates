"""CORS middleware: no wildcard by default and no exception text in a 500.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src" / "layer" / "python-common" / "python"))

from common import cors_middleware  # noqa: E402
from common.cors_middleware import create_cors_preflight_response, with_cors  # noqa: E402


def origin_header(response: dict) -> str:
    return response["headers"]["Access-Control-Allow-Origin"]


class CorsMiddlewareTest(unittest.TestCase):
    def setUp(self):
        env = mock.patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop("CORS_ALLOWED_ORIGINS", None)

    def test_the_default_origin_is_the_local_dev_server_not_a_wildcard(self):
        @with_cors()
        def handler(event, context):
            return {"statusCode": 200, "body": ""}

        self.assertEqual(origin_header(handler({}, None)), cors_middleware.DEFAULT_ORIGIN)
        self.assertEqual(origin_header(create_cors_preflight_response()), cors_middleware.DEFAULT_ORIGIN)

    def test_the_configured_origins_are_matched_against_the_request(self):
        os.environ["CORS_ALLOWED_ORIGINS"] = "https://a.example.com, https://b.example.com"

        @with_cors()
        def handler(event, context):
            return {"statusCode": 200, "body": ""}

        response = handler({"headers": {"origin": "https://b.example.com"}}, None)
        self.assertEqual(origin_header(response), "https://b.example.com")

    def test_an_unhandled_error_hides_its_detail(self):
        @with_cors()
        def handler(event, context):
            raise RuntimeError("secret table name arn:aws:dynamodb")

        with self.assertLogs(cors_middleware.logger, level="ERROR"):
            response = handler({}, None)
        self.assertEqual(response["statusCode"], 500)
        self.assertNotIn("secret", response["body"])
        self.assertEqual(json.loads(response["body"])["error"]["code"], "INTERNAL_ERROR")


if __name__ == "__main__":
    unittest.main()
