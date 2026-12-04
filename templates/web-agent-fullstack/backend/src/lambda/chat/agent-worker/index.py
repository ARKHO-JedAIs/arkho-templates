"""agent-worker: answers the chat messages send-message queued for the AI agent.

One SQS FIFO job per user message (``{user_id, chat_id, message_ids, text,
attachments, user_name, session_id, memory, actor_id}``), one at a time per
chat. For each job:

1. announces that the agent is typing,
2. reads what the user sent: a voice note becomes text (Amazon Transcribe,
   stored as the audio's transcript and announced again), an image or file is
   read by a Bedrock model when ``AGENT_VISION_MODEL_ID`` is set,
3. invokes the agent: AgentCore Runtime (``AGENT_RUNTIME_ARN``) or its Lambda
   variant (``AGENT_FUNCTION_NAME``), with the payload backend/src/agent expects
   (``channel: web``),
4. stores the answer as a ``role: agent`` text message and announces it, then,
   when the voice settings ask for it, its audio version (Amazon Polly) as a
   second message,
5. when the agent fails, the user's message is marked ``failed`` and a
   ``message_failed`` event tells the web, with a short text that is safe to show.

Only a failure before the agent is called (a malformed job) is skipped; every
other failure ends as ``message_failed`` and is logged without any message
content. A job is never retried by SQS after the agent ran: a retried turn
would run the agent (and its tools) twice.
"""
import json
import os
import re
import time
from traceback import format_exc

import boto3
from botocore.config import Config

from common import get_logger
from common.chat import agent, media, realtime, speech, store, transcription, usage, vision, voice

logger = get_logger(__name__)

AGENT_RUNTIME_ARN = os.environ.get("AGENT_RUNTIME_ARN", "")
AGENT_FUNCTION_NAME = os.environ.get("AGENT_FUNCTION_NAME", "")
# AgentCore's DEFAULT endpoint always serves the latest runtime version.
QUALIFIER = "DEFAULT"
# The agent build the runtime serves (its image tag). A live AgentCore session keeps
# running the code it started with, for hours, so the runtime session carries the build
# and a new build opens a new one. The memory keeps the job's own session id, so the
# conversation goes on.
AGENT_IMAGE_TAG = os.environ.get("AGENT_IMAGE_TAG", "")
CHANNEL = "web"
# blocked_category of an agent switched off in its prompt parameter.
AGENT_DISABLED = "agent_disabled"
AGENT_DISABLED_REASON = "El asistente está desactivado por ahora."

# Received files the vision model reads: the attachment type and its name for the agent.
READ_KINDS = {"image": "imagen", "file": "documento"}
# What the agent takes of what was read in files (its input check caps a message at 2000).
MAX_READ_CHARS = 1500

# Below the worker's own timeout (150 s), so a stuck agent ends as a failure
# instead of a Lambda timeout that SQS would retry.
AGENTCORE_READ_TIMEOUT = 110
LAMBDA_READ_TIMEOUT = 125

# What process() returns for a turn the agent took, as "Uso y costos" counts it.
RECORDED_OUTCOMES = {"answered": "answered", "blocked": "blocked", "failed": "failed"}

_clients: dict = {}


class AgentFailed(RuntimeError):
    """The agent could not produce a usable answer."""


def _client(name: str, read_timeout: int):
    if name not in _clients:
        # No retries: a retried turn would run the agent (and its tools) twice.
        _clients[name] = boto3.client(
            name,
            config=Config(read_timeout=read_timeout, connect_timeout=5, retries={"mode": "standard", "total_max_attempts": 1}),
        )
    return _clients[name]


def _parse(raw: bytes | str) -> dict:
    """The agent's JSON answer; from a server-sent stream, its last ``data:`` event."""
    text = raw.decode("utf-8") if isinstance(raw, bytes) else str(raw or "")
    try:
        result = json.loads(text)
    except ValueError:
        events = [line[5:].strip() for line in text.splitlines() if line.startswith("data:")]
        try:
            result = json.loads(events[-1]) if events else None
        except ValueError:
            result = None
    if isinstance(result, str):
        try:
            result = json.loads(result)
        except ValueError:
            pass
    if not isinstance(result, dict):
        raise AgentFailed("The agent did not answer with a JSON object")
    return result


def runtime_session_id(session_id: str) -> str:
    """The AgentCore session of this job: its session for the running agent build (at most 256)."""
    build = re.sub(r"[^A-Za-z0-9]", "", AGENT_IMAGE_TAG)[-12:]
    return f"{session_id}-{build}" if build else session_id


def invoke_agent(job: dict) -> dict:
    body = {
        "prompt": job.get("text", ""),
        "actor_id": job["actor_id"],
        "session_id": job["session_id"],
        "memory": job.get("memory", True) is not False,
        "channel": CHANNEL,
        "user_name": job.get("user_name", ""),
    }
    if isinstance(job.get("attachment"), dict):
        body["attachment"] = job["attachment"]
    payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    if AGENT_RUNTIME_ARN:
        response = _client("bedrock-agentcore", AGENTCORE_READ_TIMEOUT).invoke_agent_runtime(
            agentRuntimeArn=AGENT_RUNTIME_ARN,
            qualifier=QUALIFIER,
            runtimeSessionId=runtime_session_id(job["session_id"]),
            contentType="application/json",
            accept="application/json",
            payload=payload,
        )
        return _parse(response["response"].read())
    if AGENT_FUNCTION_NAME:
        response = _client("lambda", LAMBDA_READ_TIMEOUT).invoke(
            FunctionName=AGENT_FUNCTION_NAME,
            InvocationType="RequestResponse",
            Payload=payload,
        )
        body = response["Payload"].read()
        if response.get("FunctionError"):
            raise AgentFailed(f"The agent Lambda failed: {body[:500]!r}")
        return _parse(body)
    raise AgentFailed("Neither AGENT_RUNTIME_ARN nor AGENT_FUNCTION_NAME is set")


def store_transcript(job: dict, message_id: str, text: str, announce: bool) -> None:
    """Keeps ``text`` on the user's message (an audio's transcript, or what was read in a file) and, for
    an audio, announces the message again so the web shows it. A failure is only logged."""
    try:
        updated = store.mark_message(message_id, transcript=text)
        if updated and announce:
            realtime.announce_message(updated)
    except Exception:  # noqa: BLE001
        logger.error("A transcript of chat %s was not stored", job["chat_id"][-4:])
        logger.error(format_exc())


def transcribe_audios(job: dict) -> tuple[str, bool]:
    """``(text, any_failed)``: what the job's voice notes say, joined, and whether one could not be read."""
    texts: list[str] = []
    failed = False
    for item in job.get("attachments") or []:
        if item.get("type") != "audio":
            continue
        try:
            text = transcription.transcribe(str(item.get("key") or ""), str(item.get("contentType") or ""))
        except Exception:  # noqa: BLE001
            logger.error("An audio of chat %s could not be transcribed", job["chat_id"][-4:])
            logger.error(format_exc())
            text = ""
        if not text:
            failed = True
            continue
        texts.append(text)
        if item.get("messageId"):
            store_transcript(job, item["messageId"], text, announce=True)
            store.set_title_if_default(job["user_id"], job["chat_id"], text)
    return "\n".join(texts), failed


def read_files(job: dict, question: str) -> dict | None:
    """The images and files of the job read for the agent as one ``attachment``; None when there are none."""
    files = [item for item in job.get("attachments") or [] if item.get("type") in READ_KINDS]
    if not files:
        return None
    kind = READ_KINDS["image"] if all(item["type"] == "image" for item in files) else READ_KINDS["file"]
    budget = MAX_READ_CHARS // len(files)
    parts: list[str] = []
    any_empty = False
    for item in files:
        try:
            text = vision.read(
                str(item.get("key") or ""),
                str(item.get("contentType") or ""),
                question=question,
                filename=str(item.get("name") or ""),
            )
        except Exception:  # noqa: BLE001
            logger.error("A file of chat %s could not be read", job["chat_id"][-4:])
            logger.error(format_exc())
            continue
        if not text:
            any_empty = True
            continue
        if item.get("messageId"):
            store_transcript(job, item["messageId"], text, announce=False)
        parts.append(f"{item.get('name') or 'archivo'}: {text[:budget]}" if len(files) > 1 else text[:budget])
    if parts:
        return vision.attachment(kind, "\n".join(parts))
    return vision.attachment(kind, "" if any_empty else None)


def wants_audio_reply(job: dict) -> bool:
    """Whether the voice settings ask for this answer to be sent as audio too."""
    settings = voice.read()
    if settings[voice.PROVIDER_KEY] != "polly":
        return False
    mode = settings[voice.REPLY_KEY]
    return mode == "always" or (mode == "voice_notes" and any(a.get("type") == "audio" for a in job.get("attachments") or []))


def save_agent_message(job: dict, message_type: str, text: str = "", **extra) -> dict:
    """Stores a message of the agent in the chat and announces it; raises when it cannot be stored."""
    saved = store.save_message(job["user_id"], job["chat_id"], store.AGENT, message_type, text, **extra)
    store.touch_conversation(saved)
    realtime.announce_message(saved)
    usage.record(usage.MESSAGE, direction="out")
    return saved


def send_audio_reply(job: dict, text: str) -> None:
    """The answer read aloud, after the text one. Never fails the turn: the text already went."""
    try:
        story = speech.narrate(text)
        audio = speech.synthesize(story)
        key = media.upload_reply(job["user_id"], job["chat_id"], audio, speech.MIME_TYPE)
        save_agent_message(
            job,
            "audio",
            media={"key": key, "mimeType": speech.MIME_TYPE, "size": len(audio), "filename": "respuesta.mp3"},
            transcript=speech.speakable(story),
        )
    except ValueError:
        logger.info("Nothing to read aloud for chat %s", job["chat_id"][-4:])
    except Exception:  # noqa: BLE001
        logger.error("The audio answer for chat %s could not be made", job["chat_id"][-4:])
        logger.error(format_exc())


def fail(job: dict, reason: str = agent.FAILED_REASON) -> None:
    """Marks the user's messages of this job as failed and tells the web; nothing technical reaches the user."""
    for message_id in job.get("message_ids") or []:
        try:
            store.mark_message(message_id, status=store.FAILED)
        except Exception:  # noqa: BLE001
            logger.error(format_exc())
    for message_id in job.get("message_ids") or []:
        realtime.announce_failed(job["user_id"], job["chat_id"], message_id, reason)


def process(job: dict) -> str:
    """Answers one job and records the turn for the usage page; returns what happened."""
    turn = {"started": time.perf_counter(), "usage": None}
    outcome = answer_job(job, turn)
    recorded = RECORDED_OUTCOMES.get(outcome)
    if recorded:
        usage.record(
            usage.AGENT_TURN,
            outcome=recorded,
            model=os.environ.get("AGENT_MODEL_ID", ""),
            duration_ms=int((time.perf_counter() - turn["started"]) * 1000),
            **usage.tokens_of(turn["usage"]),
        )
    return outcome


def answer_job(job: dict, turn: dict) -> str:
    """Answers one job; ``turn`` collects what the usage record needs."""
    realtime.announce_typing(job["user_id"], job["chat_id"])
    for _ in job.get("message_ids") or []:
        usage.record(usage.MESSAGE, direction="in")

    text = str(job.get("text") or "").strip()
    heard, audio_failed = transcribe_audios(job) if voice.enabled() else ("", False)
    if heard:
        text = f"{text}\n{heard}".strip()

    attachment = read_files(job, text) if vision.enabled() else None
    if attachment:
        text = vision.caption_or_default(text, attachment["kind"])
        job = {**job, "attachment": attachment}

    if not text:
        # Only voice notes, and none could be understood.
        fail(job, agent.AUDIO_UNREADABLE_REASON if audio_failed else agent.FAILED_REASON)
        return "audio_unreadable"
    job = {**job, "text": text}

    turn["started"] = time.perf_counter()
    try:
        result = invoke_agent(job)
    except Exception:  # noqa: BLE001
        logger.error("The agent failed for chat %s", job["chat_id"][-4:])
        logger.error(format_exc())
        fail(job)
        return "failed"

    turn["usage"] = result.get("usage")
    status = str(result.get("status") or "")
    reply = str(result.get("response") or "").strip()
    if result.get("blocked_category") == AGENT_DISABLED:
        # Switched off after send-message queued the job.
        fail(job, AGENT_DISABLED_REASON)
        return "skipped_disabled"
    if status not in ("ok", "blocked") or not reply:
        logger.error("Unusable agent answer for chat %s: status %s", job["chat_id"][-4:], status or "missing")
        fail(job)
        return "failed"
    if result.get("usage"):
        logger.info("Agent usage: %s", json.dumps(result["usage"], default=str))

    try:
        save_agent_message(job, "text", reply)
    except Exception:  # noqa: BLE001
        logger.error("Could not store the agent reply of chat %s", job["chat_id"][-4:])
        logger.error(format_exc())
        fail(job)
        return "failed"
    if wants_audio_reply(job):
        send_audio_reply(job, reply)
    return "blocked" if status == "blocked" else "answered"


def handler(event, context):
    for record in event.get("Records", []):
        try:
            job = json.loads(record.get("body") or "{}")
        except ValueError:
            # Malformed for good: retrying cannot fix it.
            logger.error("Agent job %s is not JSON", record.get("messageId"))
            continue
        if not isinstance(job, dict) or not all(job.get(name) for name in ("user_id", "chat_id", "session_id", "actor_id")):
            logger.error("Agent job %s has no user, chat or session", record.get("messageId"))
            continue
        outcome = process(job)
        logger.info("Agent job for chat %s: %s", job["chat_id"][-4:], outcome)
    return {"status": "processed"}
