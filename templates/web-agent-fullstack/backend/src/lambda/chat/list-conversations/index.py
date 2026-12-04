"""list-conversations: the signed-in user's chats, most recent first.

    GET /chat/conversations

The user comes from the token (the Lambda authorizer's context), never from the
request. Needs the `chat` page permission.
"""
from traceback import format_exc

from common import create_error_response, create_success_response, get_logger, with_cors
from common.chat import http, store

logger = get_logger(__name__)


@with_cors()
def handler(event, context):
    if not http.is_allowed(event):
        return create_error_response("Tu perfil no tiene acceso al chat", 403, "FORBIDDEN")
    user_id = http.get_caller(event)["user_id"]
    if not user_id:
        return create_error_response("No se pudo identificar al usuario", 403, "FORBIDDEN")
    try:
        conversations = [store.conversation_view(item) for item in store.list_conversations(user_id)]
    except Exception:  # noqa: BLE001
        logger.error(format_exc())
        return create_error_response("No se pudieron leer las conversaciones", 500, "INTERNAL_ERROR")
    return create_success_response(data={"conversations": conversations})
