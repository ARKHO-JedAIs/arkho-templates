"""delete-conversation: removes one of the signed-in user's chats.

    DELETE /chat/conversations/{chatId}

Deletes the chat, its messages and the files uploaded or generated for it.
Idempotent: a chat that does not exist answers 204 too, and a chat of another
user is simply not found under the caller's id. Needs the `chat` page
permission.
"""
from traceback import format_exc

from common import create_error_response, create_no_content_response, get_logger, with_cors
from common.chat import http, media, store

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
    try:
        deleted = store.delete_conversation(user_id, chat_id)
    except Exception:  # noqa: BLE001
        logger.error(format_exc())
        return create_error_response("No se pudo borrar la conversación", 500, "INTERNAL_ERROR")
    # The rows are gone; a file that cannot be removed now expires with the bucket's retention.
    try:
        media.delete_files([str((item.get("media") or {}).get("key") or "") for item in deleted])
    except Exception:  # noqa: BLE001
        logger.error("The files of a deleted chat could not be removed")
        logger.error(format_exc())
    return create_no_content_response()
