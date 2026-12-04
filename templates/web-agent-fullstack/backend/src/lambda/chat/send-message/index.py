"""send-message: the signed-in user writes to the agent.

    POST /chat/messages   {chatId, text?, attachments?: [{key, type, name, contentType, size, durationSeconds?}]}

Stores what the user sent (one message per attachment; the text rides with the
first image or file as its caption, else it is a text message of its own),
announces it on the user's realtime channel and queues one agent job. The
answer comes later through realtime (agent-worker); this answers ``202`` with
the stored messages.

The user comes from the token, never from the body. Every attachment key must
be an upload made for this user and chat (``POST /chat/uploads``) and the file
must be there: its real type and size are read from storage, not trusted from
the body. Needs the `chat` page permission.
"""
import re
from traceback import format_exc

from common import create_error_response, create_success_response, get_logger, with_cors
from common.chat import agent, capabilities, http, media, messages, realtime, store

logger = get_logger(__name__)

MAX_TEXT_CHARS = 2000
MAX_ATTACHMENTS = 4
MAX_NAME_CHARS = 120
RATE_LIMITED_TEXT = "Enviaste muchos mensajes seguidos. Espera un momento antes de escribir de nuevo."
AGENT_DISABLED_TEXT = "El asistente está desactivado por ahora."


def clean_name(name: str, fallback: str) -> str:
    """A file name safe to show and to put in a header: no path, no control characters."""
    text = re.sub(r"[\x00-\x1f\x7f\\/]", "", str(name or "")).strip()
    return text[:MAX_NAME_CHARS] or fallback


def checked_attachments(user_id: str, chat_id: str, raw) -> list[dict]:
    """The attachments of the body, verified against storage; BadRequest/MediaRejected when one is not valid."""
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > MAX_ATTACHMENTS:
        raise http.BadRequest(f"attachments debe ser una lista de hasta {MAX_ATTACHMENTS}")
    allowed = capabilities.accepted_types()
    found = []
    seen = set()
    for item in raw:
        if not isinstance(item, dict):
            raise http.BadRequest("Cada adjunto debe ser un objeto")
        key = str(item.get("key") or "")
        kind = str(item.get("type") or "")
        if kind not in media.ATTACHMENT_TYPES:
            raise http.BadRequest("type debe ser image, file o audio")
        if not media.owns_upload(user_id, chat_id, key):
            raise http.BadRequest("El adjunto no corresponde a esta conversación")
        if key in seen:
            raise http.BadRequest("Un adjunto está repetido")
        seen.add(key)
        stored = media.uploaded_object(key)
        mime = media.validate_upload(kind, stored["mimeType"], stored["size"], allowed)
        attachment = {
            "key": key,
            "type": kind,
            "name": clean_name(item.get("name"), "archivo"),
            "contentType": mime,
            "size": stored["size"],
        }
        if kind == "audio":
            try:
                seconds = float(item.get("durationSeconds"))
            except (TypeError, ValueError):
                seconds = None
            if seconds is not None:
                if seconds <= 0 or seconds > media.MAX_AUDIO_SECONDS:
                    raise http.BadRequest(f"El audio puede durar hasta {media.MAX_AUDIO_SECONDS} segundos")
                attachment["durationSeconds"] = round(seconds, 1)
        found.append(attachment)
    return found


def plan(text: str, attachments: list[dict]) -> list[dict]:
    """What to store: ``[{type, text, attachment?}]`` in order.

    The typed text is the caption of the first image or file; without one (no
    attachment, or only audio) it is a text message that comes first.
    """
    caption_index = next((i for i, a in enumerate(attachments) if a["type"] != "audio"), None)
    items = []
    if text and caption_index is None:
        items.append({"type": "text", "text": text})
    for index, attachment in enumerate(attachments):
        items.append(
            {"type": attachment["type"], "text": text if index == caption_index else "", "attachment": attachment}
        )
    if not items:
        items.append({"type": "text", "text": text})
    return items


def store_messages(user_id: str, chat_id: str, items: list[dict]) -> list[dict]:
    stored = []
    for item in items:
        extra = {}
        attachment = item.get("attachment")
        if attachment:
            extra["media"] = {
                "key": attachment["key"],
                "mimeType": attachment["contentType"],
                "size": attachment["size"],
                "filename": attachment["name"],
                "durationSeconds": attachment.get("durationSeconds"),
            }
        saved = store.save_message(user_id, chat_id, store.USER, item["type"], item["text"], **extra)
        store.touch_conversation(saved)
        stored.append(saved)
    return stored


def job_attachments(items: list[dict], stored: list[dict]) -> list[dict]:
    """The attachments for the worker, each with the id of its stored message."""
    return [
        {**item["attachment"], "messageId": saved["message_id"]}
        for item, saved in zip(items, stored)
        if item.get("attachment")
    ]


@with_cors()
def handler(event, context):
    if not http.is_allowed(event):
        return create_error_response("Tu perfil no tiene acceso al chat", 403, "FORBIDDEN")
    caller = http.get_caller(event)
    user_id = caller["user_id"]
    if not user_id:
        return create_error_response("No se pudo identificar al usuario", 403, "FORBIDDEN")
    try:
        body = http.get_body(event)
        chat_id = str(body.get("chatId") or "").strip().lower()
        if not store.valid_chat_id(chat_id):
            raise http.BadRequest("chatId no es válido")
        text = str(body.get("text") or "").strip()
        if len(text) > MAX_TEXT_CHARS:
            raise http.BadRequest(f"El mensaje puede tener hasta {MAX_TEXT_CHARS} caracteres")
        attachments = checked_attachments(user_id, chat_id, body.get("attachments"))
        if not text and not attachments:
            raise http.BadRequest("Escribe un mensaje o adjunta un archivo")
    except (http.BadRequest, media.MediaRejected) as error:
        return create_error_response(str(error), 422, "VALIDATION_ERROR")

    try:
        if not agent.configured() or not agent.enabled():
            return create_error_response(AGENT_DISABLED_TEXT, 409, "AGENT_DISABLED")
        if not agent.take_turn(user_id):
            return create_error_response(RATE_LIMITED_TEXT, 429, "RATE_LIMITED")
        items = plan(text, attachments)
        stored = store_messages(user_id, chat_id, items)
    except Exception:  # noqa: BLE001
        logger.error(format_exc())
        return create_error_response("No se pudo enviar el mensaje", 500, "INTERNAL_ERROR")

    try:
        job = agent.build_job(
            user_id, chat_id, stored, text, job_attachments(items, stored), caller["name"] or caller["email"].split("@")[0]
        )
        agent.enqueue(job)
    except Exception:  # noqa: BLE001
        logger.error(format_exc())
        # Stored but never queued: show it as failed so the user can send it again.
        for item in stored:
            try:
                store.mark_message(item["message_id"], status=store.FAILED)
            except Exception:  # noqa: BLE001
                logger.error(format_exc())
        return create_error_response("No se pudo enviar el mensaje", 500, "INTERNAL_ERROR")

    for item in stored:
        realtime.announce_message(item)
    views = [messages.message_view(item) for item in stored]
    return create_success_response(data={"message": views[0], "messages": views}, status_code=202)
