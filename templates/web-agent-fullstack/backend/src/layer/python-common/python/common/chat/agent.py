"""The AI agent's side of the chat (AgentFactory), shared by send-message and agent-worker.

send-message queues each user message on the ``agent-jobs`` FIFO queue
(``enqueue``) once ``take_turn`` allows it; agent-worker invokes the agent and
publishes its answer. What is kept per user lives on the ``PROFILE_KEY`` item
of the conversations table:

* ``agent_turn_hour`` / ``agent_turns`` - the hourly rate limit counter,

and per chat, on the conversation item:

* ``agent_session_id`` / ``agent_session_at`` - the conversation the agent is
  in and when the user last wrote (the memory window, see agent_settings).

The agent is switched on and off with ``enabled`` in its prompt parameter,
without a deploy; when it is off, sending a message answers ``AGENT_DISABLED``.
"""
import hashlib
import json
import logging
import os
import time
from datetime import datetime, timezone

import boto3
from botocore.exceptions import ClientError

from . import agent_settings, store

logger = logging.getLogger(__name__)

JOBS_QUEUE_URL = os.environ.get("AGENT_JOBS_QUEUE_URL", "")
PROMPT_PARAMETER_NAME = os.environ.get("AGENT_PROMPT_PARAMETER_NAME", "")

# A prompt parameter edit (the on/off switch) is picked up within this time.
ENABLED_CACHE_SECONDS = 60

SENT_BY_AGENT = "agent"
# What the user sees when the agent could not answer (message_failed).
FAILED_REASON = "El asistente no pudo responder. Intenta enviar tu mensaje de nuevo."
AUDIO_UNREADABLE_REASON = "No pude entender tu audio. ¿Puedes escribirlo o grabarlo de nuevo?"

_clients: dict = {}
_enabled_cache: dict = {"until": 0.0, "value": True}


def _client(name: str):
    if name not in _clients:
        _clients[name] = boto3.client(name)
    return _clients[name]


def _now(moment: datetime | None = None) -> datetime:
    return moment or datetime.now(timezone.utc)


def _conditional_failed(error: Exception) -> bool:
    return (getattr(error, "response", None) or {}).get("Error", {}).get("Code") == "ConditionalCheckFailedException"


def configured() -> bool:
    """Whether this deployment has an agent (AGENT_RUNTIME is not none)."""
    return bool(JOBS_QUEUE_URL)


def rate_limit_per_hour() -> int | None:
    """Agent turns per user per hour from the live settings; None when there is no limit."""
    limit = agent_settings.read()["rateLimit"]
    return limit["perHour"] if limit["enabled"] else None


def enabled() -> bool:
    """``enabled`` of the agent prompt parameter, re-read at most once a minute.

    A parameter that cannot be read counts as off, so no work is queued for an
    agent that would fail the same way.
    """
    if not PROMPT_PARAMETER_NAME:
        return True
    if time.monotonic() < _enabled_cache["until"]:
        return _enabled_cache["value"]
    try:
        raw = _client("ssm").get_parameter(Name=PROMPT_PARAMETER_NAME)["Parameter"]["Value"]
        value = json.loads(raw).get("enabled", True) is not False
    except Exception as error:  # noqa: BLE001
        logger.error("Could not read %s: %s", PROMPT_PARAMETER_NAME, error)
        value = False
    _enabled_cache.update(until=time.monotonic() + ENABLED_CACHE_SECONDS, value=value)
    return value


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _session_base(user_id: str, chat_id: str) -> str:
    return f"web-{_digest(f'{user_id}#{chat_id}')[:24]}"


def resolve_session(user_id: str, chat_id: str, message_id: str = "", moment: datetime | None = None) -> dict:
    """The agent session of this message and whether it may use memory: ``{"session_id", "memory"}``.

    AgentCore requires a runtimeSessionId of at least 33 characters; the ids
    are hashed so they never reach the runtime's logs. The live memory setting
    decides what a session is: nothing kept (``off``), a clean one per message
    (``each_message``) or one that lasts until the user is silent for the
    configured minutes (``window``).
    """
    memory = agent_settings.read()["memory"]
    now = _now(moment)
    base = _session_base(user_id, chat_id)
    if memory["mode"] in (agent_settings.MEMORY_OFF, agent_settings.MEMORY_EACH_MESSAGE):
        token = _digest(message_id or f"{user_id}-{chat_id}-{time.time_ns()}")[:12]
        return {"session_id": f"{base}-{token}", "memory": memory["mode"] != agent_settings.MEMORY_OFF}

    table = store._require(store.conversations_table, "CHAT_CONVERSATIONS_TABLE_NAME")
    key = {"user_id": user_id, "chat_id": chat_id}
    epoch = int(now.timestamp())
    names = {"#id": "agent_session_id", "#at": "agent_session_at"}
    # Atomic: of two messages arriving together, one starts the new session and
    # the other joins it instead of starting a second one.
    try:
        table.update_item(
            Key=key,
            UpdateExpression="SET #id = :id, #at = :now",
            ConditionExpression="attribute_not_exists(#at) OR #at < :cutoff",
            ExpressionAttributeNames=names,
            ExpressionAttributeValues={
                ":id": f"{base}-{now:%Y%m%d%H%M%S}",
                ":now": epoch,
                ":cutoff": epoch - memory["minutes"] * 60,
            },
        )
        return {"session_id": f"{base}-{now:%Y%m%d%H%M%S}", "memory": True}
    except ClientError as error:
        if not _conditional_failed(error):
            raise
    current = table.update_item(
        Key=key,
        UpdateExpression="SET #at = :now",
        ExpressionAttributeNames=names,
        ExpressionAttributeValues={":now": epoch},
        ReturnValues="ALL_NEW",
    )
    return {"session_id": current["Attributes"]["agent_session_id"], "memory": True}


def actor_id(user_id: str) -> str:
    """The user as the agent's memory knows them, stable across chats and sessions."""
    return f"web-{_digest(user_id)[:32]}"


def take_turn(user_id: str, moment: datetime | None = None) -> bool:
    """Counts one agent turn for this user; False when the hour's limit is spent.

    Atomic: the counter moves only through conditional updates, so two
    messages processed at once cannot both take the last turn. Without a limit
    (switched off in the settings) every turn is allowed and nothing is counted.
    """
    limit = rate_limit_per_hour()
    if limit is None:
        return True
    table = store._require(store.conversations_table, "CHAT_CONVERSATIONS_TABLE_NAME")
    key = {"user_id": user_id, "chat_id": store.PROFILE_KEY}
    hour = _now(moment).strftime("%Y%m%d%H")
    names = {"#hour": "agent_turn_hour", "#turns": "agent_turns"}
    # Two rounds cover a concurrent reset of the counter at the turn of the hour.
    for _ in range(2):
        try:
            table.update_item(
                Key=key,
                UpdateExpression="SET #turns = #turns + :one",
                ConditionExpression="#hour = :hour AND #turns < :limit",
                ExpressionAttributeNames=names,
                ExpressionAttributeValues={":one": 1, ":hour": hour, ":limit": limit},
            )
            return True
        except ClientError as error:
            if not _conditional_failed(error):
                raise
        try:
            table.update_item(
                Key=key,
                UpdateExpression="SET #hour = :hour, #turns = :one",
                ConditionExpression="attribute_not_exists(#hour) OR #hour <> :hour",
                ExpressionAttributeNames=names,
                ExpressionAttributeValues={":one": 1, ":hour": hour},
            )
            return True
        except ClientError as error:
            if not _conditional_failed(error):
                raise
    return False


def build_job(user_id: str, chat_id: str, messages: list[dict], text: str, attachments: list[dict], user_name: str = "") -> dict:
    """The agent-worker job for one POST: the stored ``messages`` (their ids), the typed ``text`` and the ``attachments``.

    Each attachment is ``{key, type, name, contentType, size, messageId, durationSeconds?}``.
    """
    session = resolve_session(user_id, chat_id, messages[0]["message_id"])
    return {
        "user_id": user_id,
        "chat_id": chat_id,
        "message_ids": [item["message_id"] for item in messages],
        "text": text,
        "attachments": attachments,
        "user_name": user_name,
        "session_id": session["session_id"],
        "memory": session["memory"],
        "actor_id": actor_id(user_id),
    }


def enqueue(job: dict) -> None:
    """Queues one user message for agent-worker.

    The message group is the chat, so its turns run in order and in parallel
    with other chats; the deduplication id is the first message's id, so a
    retried request is not answered twice.
    """
    dedupe = job["message_ids"][0]
    _client("sqs").send_message(
        QueueUrl=JOBS_QUEUE_URL,
        MessageBody=json.dumps(job, ensure_ascii=False),
        MessageGroupId=_digest(f"{job['user_id']}#{job['chat_id']}")[:64],
        MessageDeduplicationId=_digest(dedupe),
    )
