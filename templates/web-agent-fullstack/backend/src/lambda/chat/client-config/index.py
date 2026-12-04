"""client-config: what the chat UI may offer (voice notes, voice answers, images, files).

    GET /chat/voice-config

It follows what is switched on in this deployment (vision model, voice
provider) and the limits the API enforces. Needs the `chat` page permission.
"""
from traceback import format_exc

from common import create_error_response, create_success_response, get_logger, with_cors
from common.chat import capabilities, http

logger = get_logger(__name__)


@with_cors()
def handler(event, context):
    if not http.is_allowed(event):
        return create_error_response("Tu perfil no tiene acceso al chat", 403, "FORBIDDEN")
    try:
        return create_success_response(data=capabilities.client_config())
    except Exception:  # noqa: BLE001
        logger.error(format_exc())
        return create_error_response("No se pudo leer la configuración del chat", 500, "INTERNAL_ERROR")
