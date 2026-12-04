"""Shared set-up of the chat tests: AWS stubs, the layer on the path and a loader of the Lambdas.

Run from the backend root, no AWS credentials or packages needed:

    python -m unittest discover -s test/python -v
"""
import importlib.util
import json
import sys
import types
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]


def install_aws_stubs() -> None:
    """Fake boto3/botocore so the layer imports without the real SDK."""
    boto3 = types.ModuleType("boto3")
    boto3.client = mock.MagicMock()
    boto3.resource = mock.MagicMock()
    boto3.Session = mock.MagicMock()
    dynamodb = types.ModuleType("boto3.dynamodb")
    conditions = types.ModuleType("boto3.dynamodb.conditions")
    conditions.Key = mock.MagicMock()
    botocore = types.ModuleType("botocore")
    auth = types.ModuleType("botocore.auth")
    auth.SigV4Auth = mock.MagicMock()
    awsrequest = types.ModuleType("botocore.awsrequest")
    awsrequest.AWSRequest = mock.MagicMock()
    botocore_config = types.ModuleType("botocore.config")
    botocore_config.Config = mock.MagicMock()
    exceptions = types.ModuleType("botocore.exceptions")
    exceptions.ClientError = type("ClientError", (Exception,), {})
    sys.modules.update(
        {
            "boto3": boto3,
            "boto3.dynamodb": dynamodb,
            "boto3.dynamodb.conditions": conditions,
            "botocore": botocore,
            "botocore.auth": auth,
            "botocore.awsrequest": awsrequest,
            "botocore.config": botocore_config,
            "botocore.exceptions": exceptions,
        }
    )


install_aws_stubs()
sys.path.insert(0, str(ROOT / "src" / "layer" / "python-common" / "python"))

from common.chat import agent, http, media, messages, realtime, store  # noqa: E402

USER = "11111111-aaaa-bbbb-cccc-222222222222"
OTHER_USER = "99999999-aaaa-bbbb-cccc-888888888888"
CHAT = "c0ffee00-1111-4222-8333-444455556666"


def load_lambda(group: str, name: str):
    """Imports src/lambda/<group>/<name>/index.py as a module of its own."""
    spec = importlib.util.spec_from_file_location(
        f"{group}_{name.replace('-', '_')}", ROOT / "src" / "lambda" / group / name / "index.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def request(method: str, resource: str, body=None, user: str = USER, groups: str = "admin", query=None, path=None) -> dict:
    """An API Gateway proxy event with the authorizer context of a signed-in user."""
    return {
        "httpMethod": method,
        "resource": resource,
        "body": json.dumps(body) if body is not None else None,
        "queryStringParameters": query,
        "pathParameters": path,
        "requestContext": {
            "authorizer": {"userId": user, "username": "ana", "email": "ana@example.com", "name": "Ana", "groups": groups}
        },
    }


def data(response: dict):
    return json.loads(response["body"]).get("data")


def error_code(response: dict):
    return json.loads(response["body"]).get("error", {}).get("code")
