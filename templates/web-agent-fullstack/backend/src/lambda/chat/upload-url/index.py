"""upload-url: presigns the upload of the files a message carries.

    POST /chat/uploads   {chatId, files: [{filename, contentType, size}]}

Answers ``{uploads: [{key, uploadUrl, contentType}]}``: the browser PUTs each
file to its ``uploadUrl`` with exactly that ``contentType``, then names the
``key`` in ``POST /chat/messages``. Keys live under the caller's own prefix
(``uploads/<user>/<chat>/``), so nobody can attach someone else's file. Only
the types this deployment can read are accepted (common.chat.capabilities).
Needs the `chat` page permission.
"""
from traceback import format_exc

from common import create_error_response, create_success_response, get_logger, with_cors
from common.chat import capabilities, http, media, store

logger = get_logger(__name__)

MAX_FILES = 4


@with_cors()
def handler(event, context):
    if not http.is_allowed(event):
        return create_error_response("Tu perfil no tiene acceso al chat", 403, "FORBIDDEN")
    user_id = http.get_caller(event)["user_id"]
    if not user_id:
        return create_error_response("No se pudo identificar al usuario", 403, "FORBIDDEN")
    try:
        body = http.get_body(event)
        chat_id = str(body.get("chatId") or "").strip().lower()
        if not store.valid_chat_id(chat_id):
            raise http.BadRequest("chatId no es válido")
        files = body.get("files")
        if not isinstance(files, list) or not 1 <= len(files) <= MAX_FILES:
            raise http.BadRequest(f"files debe tener entre 1 y {MAX_FILES} archivos")
        allowed = capabilities.accepted_types()
        targets = []
        for item in files:
            if not isinstance(item, dict):
                raise http.BadRequest("Cada archivo debe ser un objeto")
            content_type = str(item.get("contentType") or "")
            try:
                size = int(item.get("size"))
            except (TypeError, ValueError):
                raise http.BadRequest("size debe ser el tamaño en bytes") from None
            if size > media.HARD_CAP_BYTES:
                return create_error_response("El archivo es demasiado grande", 413, "PAYLOAD_TOO_LARGE")
            mime = media.validate_upload("", content_type, size, allowed)
            targets.append(mime)
    except (http.BadRequest, media.MediaRejected) as error:
        return create_error_response(str(error), 422, "VALIDATION_ERROR")
    try:
        uploads = []
        for mime in targets:
            key = media.new_upload_key(user_id, chat_id, mime)
            uploads.append({"key": key, "uploadUrl": media.presign_upload(key, mime), "contentType": mime})
    except Exception:  # noqa: BLE001
        logger.error(format_exc())
        return create_error_response("No se pudo preparar la subida", 500, "INTERNAL_ERROR")
    return create_success_response(data={"uploads": uploads})
