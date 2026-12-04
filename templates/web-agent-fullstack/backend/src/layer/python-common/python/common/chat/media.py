"""The files of the web chat in the private media bucket (ChatFactory).

Uploads: the browser PUTs to a presigned URL under ``uploads/<user>/<chat>/``;
the message that carries the file names that key and the backend checks it
belongs to that user and chat. Replies: the agent's voice messages are written
by the worker under ``replies/<user>/<chat>/``.

The object key is opaque to the web, which only reads a short-lived presigned
GET URL (``presign_download``).
"""
import mimetypes
import os
import re
import uuid

import boto3

MEDIA_BUCKET_NAME = os.environ.get("CHAT_MEDIA_BUCKET_NAME", "")


def _ttl_seconds() -> int:
    try:
        value = int(os.environ.get("MEDIA_URL_TTL_SECONDS", "900"))
    except ValueError:
        return 900
    return value if value > 0 else 900


MEDIA_URL_TTL_SECONDS = _ttl_seconds()
UPLOAD_URL_TTL_SECONDS = 300

UPLOAD_PREFIX = "uploads/"
REPLY_PREFIX = "replies/"

MB = 1024 * 1024
# The vision model reads at most these many bytes (see common.chat.vision).
MAX_IMAGE_BYTES = 3_750_000
MAX_FILE_BYTES = 4_500_000
MAX_AUDIO_BYTES = 10 * MB
# Nothing bigger is ever presigned, whatever the type.
HARD_CAP_BYTES = 10 * MB

try:
    MAX_AUDIO_SECONDS = max(int(os.environ.get("CHAT_MAX_AUDIO_SECONDS", "120")), 1)
except ValueError:
    MAX_AUDIO_SECONDS = 120

ATTACHMENT_TYPES = ("image", "file", "audio")

# MIME types accepted per attachment type, and the largest file of each.
ACCEPTED_TYPES: dict[str, tuple[str, ...]] = {
    "image": ("image/jpeg", "image/png", "image/webp", "image/gif"),
    "file": (
        "application/pdf",
        "text/plain",
        "text/csv",
        "text/markdown",
        "text/html",
        "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.ms-excel",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ),
    "audio": (
        "audio/webm",
        "audio/ogg",
        "audio/mpeg",
        "audio/mp4",
        "audio/m4a",
        "audio/x-m4a",
        "audio/wav",
        "audio/x-wav",
        "audio/flac",
    ),
}
MAX_BYTES = {"image": MAX_IMAGE_BYTES, "file": MAX_FILE_BYTES, "audio": MAX_AUDIO_BYTES}

# The extension a file is stored with; mimetypes is the fallback.
MEDIA_EXTENSIONS = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/m4a": "m4a",
    "audio/x-m4a": "m4a",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/flac": "flac",
    "text/plain": "txt",
    "text/csv": "csv",
    "text/markdown": "md",
    "text/html": "html",
    "application/pdf": "pdf",
    "application/vnd.ms-excel": "xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/msword": "doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
}

s3 = boto3.client("s3")


class MediaRejected(ValueError):
    """The file cannot be accepted; the message is safe to return."""


def base_mime(mime_type: str) -> str:
    """``audio/webm; codecs=opus`` -> ``audio/webm``."""
    return str(mime_type or "").split(";")[0].strip().lower()


def extension_for(mime_type: str) -> str:
    mime = base_mime(mime_type)
    if mime in MEDIA_EXTENSIONS:
        return MEDIA_EXTENSIONS[mime]
    guessed = mimetypes.guess_extension(mime) or ""
    return guessed.lstrip(".") or "bin"


def attachment_type_of(mime_type: str) -> str | None:
    """``image``, ``file`` or ``audio`` for an accepted MIME type, else None."""
    mime = base_mime(mime_type)
    return next((kind for kind, mimes in ACCEPTED_TYPES.items() if mime in mimes), None)


def accepted_types(images_and_files: bool, audio: bool) -> dict:
    """What the UI may offer: the MIME types per type, ``[]`` for what is off."""
    return {
        "image": list(ACCEPTED_TYPES["image"]) if images_and_files else [],
        "file": list(ACCEPTED_TYPES["file"]) if images_and_files else [],
        "audio": list(ACCEPTED_TYPES["audio"]) if audio else [],
    }


def validate_upload(attachment_type: str, mime_type: str, size: int, allowed: dict) -> str:
    """The cleaned MIME type of a file about to be uploaded; MediaRejected when type or size is not accepted.

    ``allowed`` is ``accepted_types(...)`` of this deployment.
    """
    mime = base_mime(mime_type)
    detected = attachment_type_of(mime)
    if detected is None or mime not in allowed.get(detected, []):
        raise MediaRejected(f"Este tipo de archivo no se acepta ({mime or 'desconocido'})")
    if attachment_type and attachment_type != detected:
        raise MediaRejected("El tipo del archivo no coincide con lo que se adjunta")
    if size <= 0:
        raise MediaRejected("El archivo está vacío")
    if size > HARD_CAP_BYTES:
        raise MediaRejected("El archivo es demasiado grande")
    if size > MAX_BYTES[detected]:
        raise MediaRejected(f"Este archivo supera el máximo de {round(MAX_BYTES[detected] / MB, 1)} MB")
    return mime


def _bucket() -> str:
    if not MEDIA_BUCKET_NAME:
        raise ValueError("CHAT_MEDIA_BUCKET_NAME is not configured")
    return MEDIA_BUCKET_NAME


def upload_prefix(user_id: str, chat_id: str) -> str:
    return f"{UPLOAD_PREFIX}{user_id}/{chat_id}/"


def new_upload_key(user_id: str, chat_id: str, mime_type: str) -> str:
    return f"{upload_prefix(user_id, chat_id)}{uuid.uuid4()}.{extension_for(mime_type)}"


def owns_upload(user_id: str, chat_id: str, key: str) -> bool:
    """Whether ``key`` is an upload made for this user and chat (never trusts the key's own claims)."""
    pattern = re.escape(upload_prefix(user_id, chat_id)) + r"[0-9a-f-]{36}\.[a-z0-9]{1,5}"
    return bool(re.fullmatch(pattern, key or ""))


def presign_upload(key: str, mime_type: str) -> str:
    """A PUT URL bound to ``key`` and its Content-Type (a different one is refused)."""
    return s3.generate_presigned_url(
        "put_object",
        Params={"Bucket": _bucket(), "Key": key, "ContentType": base_mime(mime_type)},
        ExpiresIn=UPLOAD_URL_TTL_SECONDS,
    )


def uploaded_object(key: str) -> dict:
    """``{mimeType, size}`` of an uploaded file; MediaRejected when it is not there."""
    try:
        head = s3.head_object(Bucket=_bucket(), Key=key)
    except Exception as error:  # noqa: BLE001
        raise MediaRejected("El archivo no se subió") from error
    return {"mimeType": base_mime(head.get("ContentType", "")), "size": int(head.get("ContentLength", 0))}


def upload_reply(user_id: str, chat_id: str, body: bytes, mime_type: str) -> str:
    """Stores a file the backend itself made (a voice answer) for this chat; its key."""
    key = f"{REPLY_PREFIX}{user_id}/{chat_id}/{uuid.uuid4()}.{extension_for(mime_type)}"
    s3.put_object(Bucket=_bucket(), Key=key, Body=body, ContentType=base_mime(mime_type))
    return key


def presign_download(key: str, filename: str = "") -> str:
    params = {"Bucket": _bucket(), "Key": key}
    if filename:
        safe = re.sub(r'["\\\r\n]', "", filename)[:200]
        params["ResponseContentDisposition"] = f'inline; filename="{safe}"'
    return s3.generate_presigned_url("get_object", Params=params, ExpiresIn=MEDIA_URL_TTL_SECONDS)


def delete_files(keys: list[str]) -> None:
    """Removes stored files (best effort, in batches of 1000)."""
    keys = [key for key in keys if key]
    for start in range(0, len(keys), 1000):
        s3.delete_objects(
            Bucket=_bucket(),
            Delete={"Objects": [{"Key": key} for key in keys[start : start + 1000]], "Quiet": True},
        )
