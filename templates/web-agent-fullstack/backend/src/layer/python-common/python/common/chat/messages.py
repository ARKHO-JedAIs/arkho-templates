"""A stored message as the web gets it (the ``Message`` of docs/CHAT_API.md)."""
from . import media


def message_view(item: dict) -> dict:
    """``{id, chatId, role, type, text, media?, createdAt, status}``.

    ``text`` is what was typed (the caption of a file) and, for an audio, its
    transcript. ``media.key`` stays so the web can name it; ``media.url`` is a
    presigned GET. A URL that cannot be signed leaves that message without it.
    """
    message_type = item.get("type", "text")
    text = item.get("transcript", "") if message_type == "audio" else item.get("message", "")
    view = {
        "id": item.get("message_id", ""),
        "chatId": item.get("chat_id", ""),
        "role": item.get("role", ""),
        "type": message_type,
        "text": str(text or ""),
        "createdAt": item.get("date", ""),
        "status": item.get("status", "sent"),
    }
    stored = item.get("media")
    if isinstance(stored, dict) and stored.get("key"):
        info = {
            "key": stored["key"],
            "name": str(stored.get("filename") or ""),
            "contentType": str(stored.get("mimeType") or ""),
            "size": int(stored.get("size") or 0),
        }
        if stored.get("durationSeconds") is not None:
            info["durationSeconds"] = float(stored["durationSeconds"])
        try:
            info["url"] = media.presign_download(str(stored["key"]), info["name"])
        except Exception:  # noqa: BLE001
            pass
        view["media"] = info
    return view
