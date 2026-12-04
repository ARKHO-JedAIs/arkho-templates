"""What this deployment lets the chat do, from the live settings.

Images and files need a vision model (``AGENT_VISION_MODEL_ID``) to be read;
voice notes need the voice provider on (Amazon Polly in the "Voz" settings,
which also turns on Transcribe). The UI offers only what is on, and the API
refuses the rest, so a file is never accepted just to be ignored.
"""
from . import media, vision, voice


def accepted_types() -> dict:
    return media.accepted_types(images_and_files=vision.enabled(), audio=voice.enabled())


def voice_replies() -> bool:
    """Whether the agent also answers by voice when its message fits: Polly is on and the reply mode is not ``off``."""
    settings = voice.read()
    return settings[voice.PROVIDER_KEY] == "polly" and settings[voice.REPLY_KEY] != "off"


def client_config() -> dict:
    """The body of ``GET /chat/voice-config``."""
    types = accepted_types()
    return {
        "voiceReplies": voice_replies(),
        "voiceNotes": bool(types["audio"]),
        "maxAudioSeconds": media.MAX_AUDIO_SECONDS,
        "maxAudioBytes": media.MAX_AUDIO_BYTES,
        "maxImageBytes": media.MAX_IMAGE_BYTES,
        "maxFileBytes": media.MAX_FILE_BYTES,
        "acceptedTypes": types,
    }
