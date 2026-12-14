"""The agent's protection settings, edited from the web (Agente IA > Guardrails).

One Parameter Store JSON that the agent re-reads every minute, so a change
needs no deploy:

    {"mode": "prompt",
     "prompt": {"filters": {"prompt_injection": true, "harassment_hate": true,
                            "sexual": true, "violence_threats": true},
                "words": ["competitor"],
                "message": ""},
     "aws": {"guardrailId": "", "activeVersion": ""}}

``mode``:

* ``prompt`` - the keyword pre-filter and the fixed prompt rules of the agent
               (no extra cost); ``prompt.filters`` switches its categories;
* ``aws``    - an Amazon Bedrock Guardrail applied to the model call;
               ``aws.activeVersion`` is the published version in use.

Child safety and self-harm are never switchable: they are not in ``filters``.
A missing or unreadable parameter gives the defaults, so an older deployment
keeps answering as before.
"""
import json
import logging
import os
import time

import boto3

logger = logging.getLogger(__name__)

PARAMETER_NAME = os.environ.get("AGENT_GUARDRAIL_PARAMETER_NAME", "")
CACHE_SECONDS = 60

MODE_PROMPT = "prompt"
MODE_AWS = "aws"
MODES = (MODE_PROMPT, MODE_AWS)

FILTER_KEYS = ("prompt_injection", "harassment_hate", "sexual", "violence_threats")
MAX_WORDS = 100
MAX_WORD_LENGTH = 60
MAX_MESSAGE_LENGTH = 300

_cache: dict = {"until": 0.0, "value": None}
_ssm = None


class GuardrailSettingsError(ValueError):
    """A setting the web sent that is not valid."""


def defaults() -> dict:
    return {
        "mode": MODE_PROMPT,
        "prompt": {"filters": {key: True for key in FILTER_KEYS}, "words": [], "message": ""},
        "aws": {"guardrailId": "", "activeVersion": ""},
    }


def clean_words(value) -> list[str]:
    if not isinstance(value, list):
        raise GuardrailSettingsError("words must be a list")
    words: list[str] = []
    for item in value:
        if not isinstance(item, str):
            raise GuardrailSettingsError("every word must be text")
        word = " ".join(item.split())
        if not word:
            continue
        if len(word) > MAX_WORD_LENGTH:
            raise GuardrailSettingsError(f"a word is longer than {MAX_WORD_LENGTH} characters")
        if word.lower() not in (existing.lower() for existing in words):
            words.append(word)
    if len(words) > MAX_WORDS:
        raise GuardrailSettingsError(f"at most {MAX_WORDS} words")
    return words


def merge(current: dict, changes: dict) -> dict:
    """``current`` with the validated ``changes`` applied; raises GuardrailSettingsError."""
    if not isinstance(changes, dict):
        raise GuardrailSettingsError("Expected a JSON object")
    result = {
        "mode": current["mode"],
        "prompt": {
            "filters": dict(current["prompt"]["filters"]),
            "words": list(current["prompt"]["words"]),
            "message": current["prompt"]["message"],
        },
        "aws": dict(current["aws"]),
    }
    if "mode" in changes:
        if changes["mode"] not in MODES:
            raise GuardrailSettingsError(f"mode must be one of: {', '.join(MODES)}")
        result["mode"] = changes["mode"]
    prompt = changes.get("prompt")
    if prompt is not None:
        if not isinstance(prompt, dict):
            raise GuardrailSettingsError("prompt must be an object")
        filters = prompt.get("filters")
        if filters is not None:
            if not isinstance(filters, dict):
                raise GuardrailSettingsError("prompt.filters must be an object")
            for key, enabled in filters.items():
                if key not in FILTER_KEYS:
                    raise GuardrailSettingsError(f"prompt.filters.{key} is not a known filter")
                if not isinstance(enabled, bool):
                    raise GuardrailSettingsError(f"prompt.filters.{key} must be true or false")
                result["prompt"]["filters"][key] = enabled
        if "words" in prompt:
            result["prompt"]["words"] = clean_words(prompt["words"])
        if "message" in prompt:
            message = prompt["message"]
            if not isinstance(message, str) or len(message) > MAX_MESSAGE_LENGTH:
                raise GuardrailSettingsError(f"prompt.message must be text of at most {MAX_MESSAGE_LENGTH} characters")
            result["prompt"]["message"] = message.strip()
    aws = changes.get("aws")
    if aws is not None:
        if not isinstance(aws, dict):
            raise GuardrailSettingsError("aws must be an object")
        for key in ("guardrailId", "activeVersion"):
            if key in aws:
                if not isinstance(aws[key], str):
                    raise GuardrailSettingsError(f"aws.{key} must be text")
                result["aws"][key] = aws[key].strip()
    return result


def _client():
    global _ssm
    if _ssm is None:
        _ssm = boto3.client("ssm")
    return _ssm


def _parse(raw: str) -> dict:
    """The stored JSON over the defaults; a bad field falls back to its default."""
    settings = defaults()
    try:
        stored = json.loads(raw)
    except (TypeError, ValueError):
        return settings
    if not isinstance(stored, dict):
        return settings
    for change in _field_changes(stored):
        try:
            settings = merge(settings, change)
        except GuardrailSettingsError:
            logger.warning("Ignoring an invalid guardrail setting: %s", list(change))
    return settings


def _field_changes(stored: dict):
    yield {"mode": stored.get("mode")}
    prompt = stored.get("prompt") if isinstance(stored.get("prompt"), dict) else {}
    for key, value in (prompt.get("filters") or {}).items() if isinstance(prompt.get("filters"), dict) else []:
        yield {"prompt": {"filters": {key: value}}}
    for key in ("words", "message"):
        if key in prompt:
            yield {"prompt": {key: prompt[key]}}
    aws = stored.get("aws") if isinstance(stored.get("aws"), dict) else {}
    for key, value in aws.items():
        yield {"aws": {key: value}}


def read(force: bool = False) -> dict:
    """The current settings, re-read at most once a minute."""
    if not force and time.monotonic() < _cache["until"] and _cache["value"] is not None:
        return _cache["value"]
    value = defaults()
    if PARAMETER_NAME:
        try:
            value = _parse(_client().get_parameter(Name=PARAMETER_NAME)["Parameter"]["Value"])
        except Exception as error:  # noqa: BLE001 - unreadable: the defaults keep the agent answering
            logger.error("Could not read %s: %s", PARAMETER_NAME, error)
    _cache.update(until=time.monotonic() + CACHE_SECONDS, value=value)
    return value


def write(settings: dict) -> None:
    _client().put_parameter(
        Name=PARAMETER_NAME,
        Value=json.dumps(settings, separators=(",", ":")),
        Type="String",
        Overwrite=True,
    )
    _cache.update(until=0.0, value=None)
