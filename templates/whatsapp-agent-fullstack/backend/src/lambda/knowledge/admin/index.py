"""knowledge-admin: the Conocimiento tab's API (Agente IA > Conocimiento). One proxy route, routed here.

    ANY /admin/agent/knowledge/{proxy+}

The routes, their bodies and answers are in docs/RAG_API.md; the logic is common.knowledge.service.
Reading needs the `agent` page plus `knowledge.view`; changing needs `knowledge.manage`. The work that
takes time (reading a file, structuring a section) is queued and done by worker.py.
"""
import json
import os
import sys
from traceback import format_exc

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "vendor"))

from common import access, create_error_response, create_success_response, get_logger, with_cors  # noqa: E402
from common.knowledge import service  # noqa: E402

logger = get_logger(__name__)

_state: dict = {}


def get_knowledge() -> service.Knowledge:
    if "kn" not in _state:
        _state["kn"] = service.Knowledge(service.build_deps_from_env())
    return _state["kn"]


def body_of(event: dict) -> dict:
    raw = event.get("body")
    if not raw:
        return {}
    try:
        body = json.loads(raw)
    except json.JSONDecodeError as error:
        raise service.ApiError(422, "VALIDATION_ERROR", "El cuerpo no es JSON válido") from error
    if not isinstance(body, dict):
        raise service.ApiError(422, "VALIDATION_ERROR", "Se esperaba un objeto JSON")
    return body


def actor(event: dict) -> str:
    authorizer = (event.get("requestContext") or {}).get("authorizer") or {}
    return str(authorizer.get("username") or "")


def route(event: dict):
    method = str(event.get("httpMethod") or "").upper()
    path = (event.get("pathParameters") or {}).get("proxy") or ""
    matched = service.match(method, path)
    if matched is None:
        raise service.ApiError(404, "NOT_FOUND", "Unknown route")
    name, permission, params = matched
    if not access.allowed(event, "agent") or not access.allowed(event, permission):
        action = "ver" if permission == "knowledge.view" else "cambiar"
        raise service.ApiError(403, "FORBIDDEN", f"No tienes permisos para {action} la base de conocimiento")
    status: dict = {}
    data = service.dispatch(get_knowledge(), name, params, event.get("queryStringParameters") or {}, body_of(event), actor(event), status)
    logger.info("Knowledge request", extra={"route": name, "actor": actor(event)})
    return create_success_response(data=data, status_code=status.get("code", 200))


@with_cors()
def handler(event, context):
    try:
        return route(event)
    except service.ApiError as error:
        return create_error_response(str(error), error.status, error.code)
    except Exception:  # noqa: BLE001
        logger.error(format_exc())
        return create_error_response("No se pudo completar la operación", 500, "INTERNAL_ERROR")
