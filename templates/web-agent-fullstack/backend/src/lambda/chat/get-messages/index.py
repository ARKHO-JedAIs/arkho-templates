"""get-messages: one page of one of the signed-in user's chats.

    GET /chat/conversations/{chatId}/messages?before=<iso>&limit=50

Oldest first inside the page; ``nextBefore`` is present while older messages
exist. A chat of another user does not exist for the caller: 404. Needs the
`chat` page permission.
"""
from traceback import format_exc

from common import create_error_response, create_success_response, get_logger, with_cors
from common.chat import http, messages, store

logger = get_logger(__name__)


@with_cors()
def handler(event, context):
    if not http.is_allowed(event):
        return create_error_response("Tu perfil no tiene acceso al chat", 403, "FORBIDDEN")
    user_id = http.get_caller(event)["user_id"]
    chat_id = str((event.get("pathParameters") or {}).get("chatId") or "").strip().lower()
    if not user_id:
        return create_error_response("No se pudo identificar al usuario", 403, "FORBIDDEN")
    if not store.valid_chat_id(chat_id):
        return create_error_response("chatId no es válido", 422, "VALIDATION_ERROR")
    limit_text = http.get_query(event, "limit")
    try:
        limit = int(limit_text) if limit_text else store.MESSAGES_PAGE_SIZE
    except ValueError:
        return create_error_response("limit debe ser un número", 422, "VALIDATION_ERROR")
    if not 1 <= limit <= store.MAX_PAGE_SIZE:
        return create_error_response(f"limit debe estar entre 1 y {store.MAX_PAGE_SIZE}", 422, "VALIDATION_ERROR")
    try:
        if not store.get_conversation(user_id, chat_id):
            return create_error_response("La conversación no existe", 404, "NOT_FOUND")
        page = store.list_messages(user_id, chat_id, http.get_query(event, "before") or None, limit)
    except Exception:  # noqa: BLE001
        logger.error(format_exc())
        return create_error_response("No se pudieron leer los mensajes", 500, "INTERNAL_ERROR")
    data = {"messages": [messages.message_view(item) for item in page["messages"]]}
    if page["next_before"]:
        data["nextBefore"] = page["next_before"]
    return create_success_response(data=data)
