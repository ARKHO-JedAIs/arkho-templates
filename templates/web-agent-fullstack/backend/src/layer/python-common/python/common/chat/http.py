"""Request helpers shared by the chat API handlers."""
import json

from common import access


class BadRequest(ValueError):
    """The request body or query is invalid; the message is safe to return."""


def get_body(event: dict) -> dict:
    raw = event.get("body")
    if raw is None or len(str(raw).strip()) == 0:
        return {}
    try:
        body = json.loads(raw)
    except json.JSONDecodeError as error:
        raise BadRequest("The body is not valid JSON") from error
    if not isinstance(body, dict):
        raise BadRequest("Expected a JSON object")
    return body


def get_query(event: dict, name: str) -> str:
    return str((event.get("queryStringParameters") or {}).get(name) or "").strip()


def get_caller(event: dict) -> dict:
    """Who is calling, from the Lambda authorizer context (src/lambda/core/authorizer).

    ``user_id`` is the Cognito ``sub``: the only thing the chat trusts to say
    whose conversations a request may touch.
    """
    authorizer = (event.get("requestContext") or {}).get("authorizer") or {}
    return {
        "user_id": str(authorizer.get("userId") or ""),
        "username": str(authorizer.get("username") or authorizer.get("userId") or ""),
        "email": str(authorizer.get("email") or ""),
        "name": str(authorizer.get("name") or ""),
        "groups": [group for group in str(authorizer.get("groups") or "").split(",") if group],
    }


def is_allowed(event: dict, permission: str = "chat") -> bool:
    """Whether the caller may do this: a role of theirs grants `permission` (common.access).

    `permission` is a page (`chat`, `dashboard`, `voice`) or an action
    (`agent.edit`...).
    """
    return access.allowed(event, permission)


def require_text(body: dict, name: str, max_length: int) -> str:
    value = str(body.get(name) or "").strip()
    if len(value) == 0:
        raise BadRequest(f"{name} is required")
    if len(value) > max_length:
        raise BadRequest(f"{name} must have at most {max_length} characters")
    return value
