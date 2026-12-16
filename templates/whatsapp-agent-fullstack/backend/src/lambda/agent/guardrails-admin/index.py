"""guardrails-admin: the agent's protection, edited from the web (Agente IA > Guardrails).

    GET  /admin/agent/guardrails                     settings, draft and versions
    PUT  /admin/agent/guardrails/settings            {mode?, prompt?}: the protection type and its switches
    PUT  /admin/agent/guardrails/draft               save the Amazon Bedrock guardrail's draft
    POST /admin/agent/guardrails/publish             publish the draft as a new version and use it
    POST /admin/agent/guardrails/rollback            {version}: use an older version
    GET  /admin/agent/guardrails/versions/{version}  what one version contains
    POST /admin/agent/guardrails/test                {text, source?, version?}: try a message
    DELETE /admin/agent/guardrails/versions/{version} {replaceWith?}: delete one version (the one in use needs another to take its place)
    DELETE /admin/agent/guardrails                   delete the Bedrock guardrail and every version, and go back to by-prompt

Reading needs the `agent` page; changing needs `agent.guardrails`. The
protection type, the pre-filter switches and the version in use live in one
Parameter Store JSON (common.whatsapp.guardrail_settings) that the agent
re-reads every minute. The guardrail itself (`<prefix>-agent`) is created on
the first draft save and is editable in the AWS console too; Bedrock keeps its
versions, so the draft is always the guardrail's DRAFT.
"""
import json
import os
from traceback import format_exc

import boto3
from botocore.exceptions import ClientError
from common import (
    access,
    create_error_response,
    create_success_response,
    get_logger,
    with_cors,
)
from common.whatsapp import guardrail_settings
from guardrail_config import ConfigError, default_config, from_api, normalize, summarize, to_api
from guardrail_config import blocked as is_blocked

logger = get_logger(__name__)

GUARDRAIL_NAME = os.environ.get("AGENT_GUARDRAIL_NAME", "")
DRAFT = "DRAFT"
MAX_TEST_CHARS = 2000
MAX_COMMENT_CHARS = 200

_clients: dict = {}


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code


def client(service: str):
    if service not in _clients:
        _clients[service] = boto3.client(service)
    return _clients[service]


def actor(event: dict) -> str:
    authorizer = (event.get("requestContext") or {}).get("authorizer") or {}
    return str(authorizer.get("username") or "")


def body_of(event: dict) -> dict:
    raw = event.get("body")
    if not raw:
        return {}
    try:
        body = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ApiError(422, "VALIDATION_ERROR", "The body is not valid JSON") from error
    if not isinstance(body, dict):
        raise ApiError(422, "VALIDATION_ERROR", "Expected a JSON object")
    return body


def error_code(error: ClientError) -> str:
    return str((error.response.get("Error") or {}).get("Code") or "")


def bedrock_error(error: ClientError) -> ApiError:
    code = error_code(error)
    message = str((error.response.get("Error") or {}).get("Message") or "Bedrock rejected the request")
    if code in ("ValidationException", "ConflictException"):
        return ApiError(422 if code == "ValidationException" else 409, code.upper(), message)
    if code == "ResourceNotFoundException":
        return ApiError(404, "NOT_FOUND", message)
    if code in ("AccessDeniedException", "UnauthorizedOperation"):
        return ApiError(403, "FORBIDDEN", message)
    raise error


def find_guardrail_id(settings: dict) -> str:
    """The guardrail's id: the one in the settings, else the one named like the deployment, else ''."""
    known = settings["aws"]["guardrailId"]
    if known:
        return known
    if not GUARDRAIL_NAME:
        return ""
    token = None
    while True:
        page = client("bedrock").list_guardrails(**({"nextToken": token} if token else {}))
        for item in page.get("guardrails", []):
            if item.get("name") == GUARDRAIL_NAME and item.get("version") == DRAFT:
                return str(item["id"])
        token = page.get("nextToken")
        if not token:
            return ""


def read_config(guardrail_id: str, version: str) -> dict:
    return from_api(client("bedrock").get_guardrail(guardrailIdentifier=guardrail_id, guardrailVersion=version))


def list_versions(guardrail_id: str) -> list[dict]:
    versions = []
    token = None
    while True:
        page = client("bedrock").list_guardrails(
            guardrailIdentifier=guardrail_id, **({"nextToken": token} if token else {})
        )
        for item in page.get("guardrails", []):
            if item.get("version") != DRAFT:
                created = item.get("createdAt")
                versions.append(
                    {
                        "version": str(item["version"]),
                        "createdAt": created.isoformat() if hasattr(created, "isoformat") else None,
                        "comment": item.get("description") or "",
                    }
                )
        token = page.get("nextToken")
        if not token:
            break
    return sorted(versions, key=lambda item: int(item["version"]), reverse=True)


def overview(settings: dict) -> dict:
    guardrail_id = find_guardrail_id(settings)
    result = {
        "settings": settings,
        "exists": bool(guardrail_id),
        "draft": default_config(),
        "versions": [],
        "hasChanges": False,
    }
    if not guardrail_id:
        return result
    try:
        result["draft"] = read_config(guardrail_id, DRAFT)
        result["versions"] = list_versions(guardrail_id)
        active = settings["aws"]["activeVersion"]
        result["hasChanges"] = (
            not active or any(item["version"] == active for item in result["versions"])
            and read_config(guardrail_id, active) != result["draft"]
        )
    except ClientError as error:
        if error_code(error) != "ResourceNotFoundException":
            raise
        result["exists"] = False
    return result


def save_settings(event: dict) -> dict:
    changes = body_of(event)
    current = guardrail_settings.read(force=True)
    try:
        updated = guardrail_settings.merge(current, {key: changes[key] for key in ("mode", "prompt") if key in changes})
    except guardrail_settings.GuardrailSettingsError as error:
        raise ApiError(422, "VALIDATION_ERROR", str(error)) from error
    if updated["mode"] == guardrail_settings.MODE_AWS and not updated["aws"]["activeVersion"]:
        raise ApiError(422, "VALIDATION_ERROR", "Publish a version of the guardrail before using it")
    guardrail_settings.write(updated)
    logger.info(json.dumps({"audit": "guardrail-settings", "actor": actor(event), "settings": updated}, sort_keys=True))
    return overview(updated)


def save_draft(event: dict) -> dict:
    try:
        config = normalize(body_of(event).get("config"))
    except ConfigError as error:
        raise ApiError(422, "VALIDATION_ERROR", str(error)) from error
    arguments = to_api(config)
    if not any(key.endswith("PolicyConfig") for key in arguments):
        raise ApiError(422, "VALIDATION_ERROR", "Turn on at least one filter, topic, word or sensitive data type")
    settings = guardrail_settings.read(force=True)
    guardrail_id = find_guardrail_id(settings)
    try:
        if guardrail_id:
            client("bedrock").update_guardrail(guardrailIdentifier=guardrail_id, name=GUARDRAIL_NAME, **arguments)
        else:
            created = client("bedrock").create_guardrail(
                name=GUARDRAIL_NAME, description="Agent guardrail managed from the web", **arguments
            )
            guardrail_id = str(created["guardrailId"])
    except ClientError as error:
        raise bedrock_error(error) from error
    if settings["aws"]["guardrailId"] != guardrail_id:
        settings = guardrail_settings.merge(settings, {"aws": {"guardrailId": guardrail_id}})
        guardrail_settings.write(settings)
    logger.info(json.dumps({"audit": "guardrail-draft", "actor": actor(event), "guardrailId": guardrail_id}))
    return overview(settings)


def publish(event: dict) -> dict:
    settings = guardrail_settings.read(force=True)
    guardrail_id = find_guardrail_id(settings)
    if not guardrail_id:
        raise ApiError(409, "CONFLICT", "Save the draft before publishing")
    comment = str(body_of(event).get("comment") or "").strip()[:MAX_COMMENT_CHARS]
    try:
        created = client("bedrock").create_guardrail_version(
            guardrailIdentifier=guardrail_id, **({"description": comment} if comment else {})
        )
    except ClientError as error:
        raise bedrock_error(error) from error
    version = str(created["version"])
    settings = guardrail_settings.merge(settings, {"aws": {"guardrailId": guardrail_id, "activeVersion": version}})
    guardrail_settings.write(settings)
    logger.info(json.dumps({"audit": "guardrail-publish", "actor": actor(event), "version": version}))
    return overview(settings)


def rollback(event: dict) -> dict:
    version = str(body_of(event).get("version") or "").strip()
    settings = guardrail_settings.read(force=True)
    guardrail_id = find_guardrail_id(settings)
    if not guardrail_id or version not in {item["version"] for item in list_versions(guardrail_id)}:
        raise ApiError(404, "NOT_FOUND", "That version does not exist")
    settings = guardrail_settings.merge(settings, {"aws": {"guardrailId": guardrail_id, "activeVersion": version}})
    guardrail_settings.write(settings)
    logger.info(json.dumps({"audit": "guardrail-rollback", "actor": actor(event), "version": version}))
    return overview(settings)


def version_detail(event: dict) -> dict:
    version = str((event.get("pathParameters") or {}).get("version") or "")
    guardrail_id = find_guardrail_id(guardrail_settings.read(force=True))
    if not guardrail_id or not version.isdigit():
        raise ApiError(404, "NOT_FOUND", "That version does not exist")
    try:
        return {"version": version, "config": read_config(guardrail_id, version)}
    except ClientError as error:
        raise bedrock_error(error) from error


def delete_guardrail(event: dict) -> dict:
    settings = guardrail_settings.read(force=True)
    guardrail_id = find_guardrail_id(settings)
    if guardrail_id:
        try:
            client("bedrock").delete_guardrail(guardrailIdentifier=guardrail_id)
        except ClientError as error:
            if error_code(error) != "ResourceNotFoundException":
                raise bedrock_error(error) from error
    # The agent must never keep pointing at a guardrail that no longer exists.
    settings = guardrail_settings.merge(
        settings, {"mode": guardrail_settings.MODE_PROMPT, "aws": {"guardrailId": "", "activeVersion": ""}}
    )
    guardrail_settings.write(settings)
    logger.info(json.dumps({"audit": "guardrail-delete", "actor": actor(event), "guardrailId": guardrail_id}))
    return {"settings": settings, "exists": False, "draft": default_config(), "versions": [], "hasChanges": False}


def delete_version(event: dict) -> dict:
    version = str((event.get("pathParameters") or {}).get("version") or "")
    settings = guardrail_settings.read(force=True)
    guardrail_id = find_guardrail_id(settings)
    published = [item["version"] for item in list_versions(guardrail_id)] if guardrail_id else []
    if version not in published:
        raise ApiError(404, "NOT_FOUND", "That version does not exist")
    others = [item for item in published if item != version]
    if not others:
        raise ApiError(409, "CONFLICT", "It is the only version: delete the guardrail instead")
    if version == settings["aws"]["activeVersion"]:
        replacement = str(body_of(event).get("replaceWith") or "").strip()
        if replacement not in others:
            raise ApiError(422, "VALIDATION_ERROR", "Choose another version to use in its place")
        # The agent switches first, so it never points at a version that is gone.
        settings = guardrail_settings.merge(settings, {"aws": {"activeVersion": replacement}})
        guardrail_settings.write(settings)
    try:
        client("bedrock").delete_guardrail(guardrailIdentifier=guardrail_id, guardrailVersion=version)
    except ClientError as error:
        raise bedrock_error(error) from error
    logger.info(json.dumps({"audit": "guardrail-version-delete", "actor": actor(event), "version": version}))
    return overview(settings)


def run_test(event: dict) -> dict:
    body = body_of(event)
    text = body.get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEST_CHARS:
        raise ApiError(422, "VALIDATION_ERROR", f"Write a message of up to {MAX_TEST_CHARS} characters")
    source = body.get("source") or "INPUT"
    if source not in ("INPUT", "OUTPUT"):
        raise ApiError(422, "VALIDATION_ERROR", "source must be INPUT or OUTPUT")
    version = str(body.get("version") or DRAFT)
    if version != DRAFT and not version.isdigit():
        raise ApiError(422, "VALIDATION_ERROR", "version must be DRAFT or a version number")
    guardrail_id = find_guardrail_id(guardrail_settings.read(force=True))
    if not guardrail_id:
        raise ApiError(409, "CONFLICT", "Save the draft before testing")
    try:
        answer = client("bedrock-runtime").apply_guardrail(
            guardrailIdentifier=guardrail_id,
            guardrailVersion=version,
            source=source,
            content=[{"text": {"text": text}}],
        )
    except ClientError as error:
        raise bedrock_error(error) from error
    changed = answer.get("action") == "GUARDRAIL_INTERVENED"
    blocked = changed and is_blocked(answer)
    outputs = "".join(item.get("text", "") for item in answer.get("outputs") or [])
    # Hiding a piece of data is not blocking: the text goes on with the data masked.
    return {
        "blocked": blocked,
        "masked": changed and not blocked,
        "message": outputs if changed else "",
        "found": summarize(answer),
    }


READ_ROUTES = {
    ("GET", "/admin/agent/guardrails"): lambda event: overview(guardrail_settings.read(force=True)),
    ("GET", "/admin/agent/guardrails/versions/{version}"): version_detail,
}
WRITE_ROUTES = {
    ("PUT", "/admin/agent/guardrails/settings"): save_settings,
    ("PUT", "/admin/agent/guardrails/draft"): save_draft,
    ("POST", "/admin/agent/guardrails/publish"): publish,
    ("POST", "/admin/agent/guardrails/rollback"): rollback,
    ("POST", "/admin/agent/guardrails/test"): run_test,
    ("DELETE", "/admin/agent/guardrails"): delete_guardrail,
    ("DELETE", "/admin/agent/guardrails/versions/{version}"): delete_version,
}


def route(event: dict):
    key = (str(event.get("httpMethod") or "").upper(), str(event.get("resource") or ""))
    if key in READ_ROUTES:
        if not access.allowed(event, "agent"):
            raise ApiError(403, "FORBIDDEN", "You cannot see the guardrails")
        return create_success_response(data=READ_ROUTES[key](event))
    if key in WRITE_ROUTES:
        if not access.allowed(event, "agent.guardrails"):
            raise ApiError(403, "FORBIDDEN", "You cannot change the guardrails")
        return create_success_response(data=WRITE_ROUTES[key](event))
    raise ApiError(404, "NOT_FOUND", "Unknown route")


@with_cors()
def handler(event, context):
    try:
        return route(event)
    except ApiError as error:
        return create_error_response(str(error), error.status, error.code)
    except Exception:  # noqa: BLE001
        logger.error(format_exc())
        return create_error_response("Failed to manage the guardrails", 500, "INTERNAL_ERROR")
