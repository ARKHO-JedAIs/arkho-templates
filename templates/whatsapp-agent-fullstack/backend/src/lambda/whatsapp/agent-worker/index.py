"""agent-worker: answers the WhatsApp messages ws-handler queued for the AI agent.

One SQS FIFO job per customer message (``{phone, message_id, text, user_name,
session_id, actor_id, origination_phone_number_id}``), one at a time per
customer. A job with ``source: team`` is a message a person of the team wrote
from the web while holding the conversation; the agent gets it flagged as such
and answers the customer. For each job:

1. skips it when a person took the conversation or WhatsApp's 24 hour window
   closed (only a template could reach the customer then),
2. invokes the agent: AgentCore Runtime (``AGENT_RUNTIME_ARN``) or its Lambda
   variant (``AGENT_FUNCTION_NAME``), with the payload backend/agent expects,
3. sends the reply as text and stores it as ``sent_by: agent`` (the web labels
   it "Agente IA"), announcing it live,
4. ``blocked`` (off-topic) turns are counted: the third one in 24 hours hands
   the conversation to a person,
5. when the agent fails, the conversation goes to a person with an internal
   notice; the customer never gets an error.

Optional features, each off until its variable is set (the job then goes as before):

* Vision (``AGENT_VISION_MODEL_ID``): an image arrives with ``image`` and a document
  (PDF, Excel, Word, CSV, text) with ``document`` (``{key, mimeType, filename}``). A
  Bedrock model reads it (``common.whatsapp.vision``; of a document only what the caption
  asks for) and the agent gets the caption plus that text as ``attachment``, stored on the
  received message as its ``transcript``.
* Interactive answers: an agent answer may carry ``buttons``, ``list`` and ``location``
  (``common.whatsapp.interactive``). Buttons or a list take the answer text as their body
  when it fits (stored as an ``interactive`` message, ``body [Title] [Title]``), else the
  text goes first and they follow; if the interactive send fails the plain text goes. A
  location is a pin sent after the text. Their failure never fails the turn.
* Narration (``AGENT_NARRATION_MODEL_ID``): the answer read aloud is first retold as
  natural speech (``speech.narrate``), and that retelling is the audio's transcript.

``handoff: true`` means the agent's own handoff tool already handed the
conversation over; its reply (the handoff message) is still sent.

Only a failure before the agent is called (reading the conversation) raises,
so SQS retries the job; after two attempts it lands in the dead-letter queue.
"""
import json
import os
import re
import time
from traceback import format_exc

import boto3
from botocore.config import Config

from common import get_logger
from common.whatsapp import (
    agent,
    config,
    interactive,
    media,
    messaging,
    realtime,
    speech,
    store,
    transcription,
    usage,
    vision,
    voice,
)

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
CHANNEL = "whatsapp"
# ``source`` of a job a team member queued from the web (POST /whatsapp/agent-message).
TEAM_SOURCE = "team"
# blocked_category of an agent switched off in its prompt parameter.
AGENT_DISABLED = "agent_disabled"
# Only abuse counts towards handing the customer to a person: an empty or
# over-long message is a mistake, not an offence. Mirrors OFFENSE_CATEGORIES
# in agent/src/agent_core/safety/rules.py (the agent image is not importable here).
OFFENSE_CATEGORIES = frozenset(
    {"prompt_injection", "sexual", "sexual_minors", "harassment_hate", "violence_threats", "output_leak"}
)

# WhatsApp rejects a text over 4096 characters; a little margin under it.
MAX_TEXT_CHARS = 4000
IMAGE_PLACEHOLDER = "[Imagen]"
DOCUMENT_PLACEHOLDER = "[Documento]"
# Received files the vision model reads: job field, the placeholder ws-handler writes, its name.
READ_FILES = (("image", IMAGE_PLACEHOLDER, "imagen"), ("document", DOCUMENT_PLACEHOLDER, "documento"))
# The body of the buttons or list that follow an answer too long to be their body.
CHOOSE_BODY = "Elige una opción:"
# What an agent that does not remember between messages may still be told: what it
# never took part in. Its own earlier answers and the customer's earlier messages stay out.
CONTEXT_WITHOUT_HISTORY = ("template", "team", "auto_reply")

# Below the worker's own timeout (150 s), so a stuck agent ends as a handoff
# instead of a Lambda timeout that SQS would retry.
AGENTCORE_READ_TIMEOUT = 110
LAMBDA_READ_TIMEOUT = 125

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


def recent_activity_for(job: dict) -> list[dict]:
    """What the customer saw since the agent's last answer, read from the inbox.

    Templates (sent from the web or by the system), what a person of the team
    wrote and what the customer wrote meanwhile never pass through the agent,
    so a reply to them would reach it without context. They are already
    stored, so they are read here, before the message being answered (its own
    date bounds the query, so later messages still queued are not taken).
    The memory setting decides how much the agent may know: nothing when it
    keeps no memory, only what it never took part in when each message starts
    clean. Best effort: without them the turn still runs.
    """
    if job.get("memory", True) is False:
        return []
    try:
        mode = agent.agent_settings.read()["memory"]["mode"]
        if mode == agent.agent_settings.MEMORY_OFF:
            return []
        key = store.find_message_key(job["message_id"]) if job.get("message_id") else None
        before = key["date"] if key else store.now_iso()
        activity = agent.recent_activity(store.list_messages(job["phone"], before))
        if mode == agent.agent_settings.MEMORY_EACH_MESSAGE:
            activity = [item for item in activity if item["from"] in CONTEXT_WITHOUT_HISTORY]
        return activity
    except Exception:  # noqa: BLE001
        logger.error("Could not read the recent activity of %s", job["phone"][-4:])
        logger.error(format_exc())
        return []


def runtime_session_id(session_id: str) -> str:
    """The AgentCore session of this job: its session for the running agent build (at most 256)."""
    build = re.sub(r"[^A-Za-z0-9]", "", AGENT_IMAGE_TAG)[-12:]
    return f"{session_id}-{build}" if build else session_id


def invoke_agent(job: dict) -> dict:
    body = {
        "prompt": job.get("text", ""),
        "actor_id": job.get("actor_id") or agent.actor_id(job["phone"]),
        "session_id": job["session_id"],
        "memory": job.get("memory", True) is not False,
        "channel": CHANNEL,
        "user_name": job.get("user_name", ""),
        # Not part of the memory identity (actor_id is a hash): only the
        # agent's handoff tool uses it, to find the conversation.
        "phone": job["phone"],
    }
    if isinstance(job.get("attachment"), dict):
        body["attachment"] = job["attachment"]
    if job.get("source") == TEAM_SOURCE:
        body["source"] = TEAM_SOURCE
    activity = recent_activity_for(job)
    if activity:
        body["recent_activity"] = activity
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


def split_message(text: str, limit: int = MAX_TEXT_CHARS) -> list[str]:
    """``text`` in pieces WhatsApp accepts (its text limit is 4096), cut between
    paragraphs, then lines, then words, so no piece breaks a line in two."""
    text = text.strip()
    if len(text) <= limit:
        return [text] if text else []
    pieces: list[str] = []
    rest = text
    while len(rest) > limit:
        window = rest[: limit + 1]
        cut = next((window.rfind(sep) for sep in ("\n\n", "\n", " ") if window.rfind(sep) > limit // 2), limit)
        pieces.append(rest[:cut].rstrip())
        # Only the break is dropped: an indented line keeps its indentation in the next piece.
        rest = rest[cut:].lstrip("\n") if rest[cut] == "\n" else rest[cut:].lstrip()
    if rest:
        pieces.append(rest)
    return pieces


def send_reply(job: dict, text: str, sent_by: str = agent.SENT_BY_AGENT) -> None:
    """Sends the text, in several messages when it is longer than WhatsApp accepts."""
    phone = job["phone"]
    for piece in split_message(text):
        message_id = messaging.send_text(phone, piece, job.get("origination_phone_number_id") or None)
        # That piece already reached the customer: a failure storing it is only logged.
        try:
            sent = store.save_message(
                phone,
                store.OUTBOUND,
                "text",
                piece,
                message_id=message_id,
                sent_by=sent_by,
                status="sent",
            )
            realtime.announce_message(realtime.MESSAGE_SENT, sent, store.touch_conversation(sent))
        except Exception:  # noqa: BLE001
            logger.error("Reply to %s sent but not stored", phone[-4:])
            logger.error(format_exc())


def _store_sent(phone: str, message_type: str, text: str, message_id: str | None, **extra) -> None:
    """Stores and announces a message that already reached the customer: a failure is only logged."""
    try:
        sent = store.save_message(
            phone,
            store.OUTBOUND,
            message_type,
            text,
            message_id=message_id,
            sent_by=agent.SENT_BY_AGENT,
            status="sent",
            **extra,
        )
        realtime.announce_message(realtime.MESSAGE_SENT, sent, store.touch_conversation(sent))
    except Exception:  # noqa: BLE001
        logger.error("A %s message to %s was sent but not stored", message_type, phone[-4:])
        logger.error(format_exc())


def offer_choices(job: dict, body: str, offer: dict) -> bool:
    """Sends ``body`` with the answer's buttons or list; False when WhatsApp refused it."""
    phone = job["phone"]
    origination = job.get("origination_phone_number_id") or None
    try:
        if "buttons" in offer:
            message_id = messaging.send_buttons(phone, body, offer["buttons"], origination)
            labels = [b["title"] for b in offer["buttons"]]
        else:
            message_id = messaging.send_list(phone, body, offer["list"]["button"], offer["list"]["rows"], origination)
            labels = [row["title"] for row in offer["list"]["rows"]]
    except Exception:  # noqa: BLE001
        logger.error("Interactive options for %s could not be sent", phone[-4:])
        logger.error(format_exc())
        return False
    _store_sent(
        phone, "interactive", interactive.stored_text(body, labels), message_id, options=interactive.stored_options(offer)
    )
    return True


def send_location_pin(job: dict, place: dict) -> None:
    """The answer's location as a native pin, stored like a received one. Never fails the turn."""
    phone = job["phone"]
    origination = job.get("origination_phone_number_id") or None
    try:
        message_id = messaging.send_location(
            phone,
            place["latitude"],
            place["longitude"],
            place.get("name", ""),
            place.get("address", ""),
            origination,
        )
    except Exception:  # noqa: BLE001
        logger.error("The location for %s could not be sent", phone[-4:])
        logger.error(format_exc())
        return
    label = place.get("name") or place.get("address") or ""
    _store_sent(phone, "location", f"{interactive.LOCATION_PLACEHOLDER} {label}".strip(), message_id, payload=place)


def send_answer(job: dict, text: str, result: dict) -> None:
    """The agent's answer: its text, with the buttons or list it offered and then its location.

    The text is the body of the buttons or list when it fits (one message, no repetition);
    otherwise it goes first and they follow under a short body. When the interactive send
    fails the plain text goes instead, so the customer always gets the answer."""
    offer = interactive.offer(result)
    kind = "buttons" if "buttons" in offer else "list"
    fits = len(text) <= min(interactive.body_limit(kind), MAX_TEXT_CHARS)
    delivered = bool(offer) and fits and offer_choices(job, text, offer)
    if not delivered:
        send_reply(job, text)
        if offer and not fits:
            offer_choices(job, CHOOSE_BODY, offer)
    place = interactive.location(result.get("location"))
    if place:
        send_location_pin(job, place)


def read_file(job: dict, field: str, question: str = "") -> str | None:
    """The text read in the job's image or document (``field``), stored on the received
    message; None if it could not be read."""
    stored = job.get(field) if isinstance(job.get(field), dict) else {}
    phone = job["phone"]
    try:
        text = vision.read(
            str(stored.get("key") or ""),
            str(stored.get("mimeType") or ""),
            question=question,
            filename=str(stored.get("filename") or ""),
        )
    except Exception:  # noqa: BLE001
        logger.error("The %s of %s could not be read", field, phone[-4:])
        logger.error(format_exc())
        return None
    if text and job.get("message_id"):
        # Only for the web: the agent already has the text, a failure is logged.
        try:
            updated = store.mark_message(job["message_id"], transcript=text)
            if updated:
                realtime.publish(phone, realtime.MESSAGE_UPDATED, payload=media.exposed(updated))
        except Exception:  # noqa: BLE001
            logger.error("Text read from the %s of %s not stored", field, phone[-4:])
            logger.error(format_exc())
    return text


def transcribe_audio(job: dict) -> str:
    """The text of the job's voice note, stored on the received message; empty if none."""
    audio = job["audio"]
    phone = job["phone"]
    try:
        text = transcription.transcribe(str(audio.get("key") or ""), str(audio.get("mimeType") or ""))
    except Exception:  # noqa: BLE001
        logger.error("The audio of %s could not be transcribed", phone[-4:])
        logger.error(format_exc())
        return ""
    if text and job.get("message_id"):
        # Only for the web, which shows it under the audio: a failure is logged.
        try:
            updated = store.mark_message(job["message_id"], transcript=text)
            if updated:
                realtime.publish(phone, realtime.MESSAGE_UPDATED, payload=media.exposed(updated))
        except Exception:  # noqa: BLE001
            logger.error("Transcript of %s not stored", phone[-4:])
            logger.error(format_exc())
    return text


def wants_audio_reply(job: dict) -> bool:
    """Whether the voice settings ask for this answer to be sent as audio too."""
    settings = voice.read()
    if settings[voice.PROVIDER_KEY] != "polly":
        return False
    mode = settings[voice.REPLY_KEY]
    return mode == "always" or (mode == "voice_notes" and bool(job.get("audio")))


def send_audio_reply(job: dict, text: str) -> None:
    """The answer read aloud, after the text one. Never fails the turn: the text already went."""
    phone = job["phone"]
    origination = job.get("origination_phone_number_id") or None
    try:
        story = speech.narrate(text)
        audio = speech.synthesize(story)
        key = media.upload_outbound(audio, speech.MIME_TYPE)
        message_id = messaging.send_media(phone, "audio", media.post_to_whatsapp(key, origination), origination_phone_number_id=origination)
        sent = store.save_message(
            phone,
            store.OUTBOUND,
            "audio",
            "[Audio]",
            message_id=message_id,
            sent_by=agent.SENT_BY_AGENT,
            status="sent",
            media={"key": key, "mimeType": speech.MIME_TYPE, "size": len(audio)},
            transcript=speech.speakable(story),
        )
        realtime.announce_message(realtime.MESSAGE_SENT, media.exposed(sent), store.touch_conversation(sent))
    except ValueError:
        logger.info("Nothing to read aloud for %s", phone[-4:])
    except Exception:  # noqa: BLE001
        logger.error("The audio answer for %s could not be sent", phone[-4:])
        logger.error(format_exc())


def fail(job: dict) -> None:
    """Hands the conversation to a person; the customer gets nothing technical."""
    try:
        agent.hand_to_person(job["phone"], agent.AGENT_FAILED, agent.FAILED_NOTICE)
    except Exception:  # noqa: BLE001
        logger.error("Could not hand %s to a person", job["phone"][-4:])
        logger.error(format_exc())


# What process() returns for a turn the agent took, as "Uso y costos" counts it.
# Said to a customer whose voice note could not be turned into text.
AUDIO_UNREADABLE_TEXT = "No pude entender tu audio. ¿Puedes escribirme tu consulta o enviarlo de nuevo?"
RECORDED_OUTCOMES = {"answered": "answered", "handoff": "handoff", "blocked": "blocked", "blocked_handoff": "handoff", "failed": "failed"}


def process(job: dict) -> str:
    """Answers one job and records the turn for the usage page; returns what happened."""
    turn = {"started": time.perf_counter(), "usage": None}
    # Nothing may escape: a raise would put the job back in its FIFO group, which
    # blocks the customer's next messages until it is redelivered, with no reply.
    try:
        outcome = answer_job(job, turn)
    except Exception:  # noqa: BLE001
        logger.error("Unexpected error answering %s", job["phone"][-4:])
        logger.error(format_exc())
        fail(job)
        outcome = "failed"
    recorded = RECORDED_OUTCOMES.get(outcome)
    if recorded:
        try:
            usage.record(
                usage.AGENT_TURN,
                outcome=recorded,
                model=os.environ.get("AGENT_MODEL_ID", ""),
                duration_ms=int((time.perf_counter() - turn["started"]) * 1000),
                **usage.tokens_of(turn["usage"]),
            )
        except Exception:  # noqa: BLE001
            logger.error(format_exc())
    return outcome


def answer_job(job: dict, turn: dict) -> str:
    """Answers one job; ``turn`` collects what the usage record needs."""
    phone = job["phone"]
    conversation = store.get_conversation(phone)
    if store.is_answered_by_person(conversation):
        return "skipped_human"
    if not store.window_open(conversation):
        return "skipped_window"

    if isinstance(job.get("audio"), dict) and voice.enabled():
        text = transcribe_audio(job)
        if not text:
            send_reply(job, AUDIO_UNREADABLE_TEXT)
            return "audio_unreadable"
        job = {**job, "text": text}

    if vision.enabled():
        for field, placeholder, kind in READ_FILES:
            if field in job:
                caption = str(job.get("text") or "").removeprefix(placeholder).strip()
                seen = read_file(job, field, caption)
                # The caption is the user's message; what was read goes apart, presented by the
                # agent as read by the system, so the model does not take it for a user's claim.
                job = {**job, "text": vision.caption_or_default(caption, kind), "attachment": vision.attachment(kind, seen)}
                break

    turn["started"] = time.perf_counter()
    try:
        result = invoke_agent(job)
    except Exception:  # noqa: BLE001
        logger.error("The agent failed for %s", phone[-4:])
        logger.error(format_exc())
        fail(job)
        return "failed"

    turn["usage"] = result.get("usage")
    status = str(result.get("status") or "")
    reply = str(result.get("response") or "").strip()
    handoff = result.get("handoff") is True
    if result.get("blocked_category") == AGENT_DISABLED:
        # Switched off after ws-handler queued the job: answer as it would now.
        try:
            fallback = config.auto_reply_message()
            if fallback:
                send_reply(job, fallback, sent_by="assistant")
        except Exception:  # noqa: BLE001
            logger.error(format_exc())
        return "skipped_disabled"
    if status not in ("ok", "blocked") or (not reply and not handoff):
        logger.error("Unusable agent answer for %s: status %s", phone[-4:], status or "missing")
        fail(job)
        return "failed"
    if result.get("usage"):
        logger.info("Agent usage: %s", json.dumps(result["usage"], default=str))

    # A person may have taken the conversation while the agent was thinking.
    if not handoff and store.is_answered_by_person(store.get_conversation(phone)):
        return "skipped_human"

    if reply:
        try:
            send_answer(job, reply, result)
        except Exception:  # noqa: BLE001
            logger.error("Could not send the agent reply to %s", phone[-4:])
            logger.error(format_exc())
            fail(job)
            return "failed"
        if wants_audio_reply(job):
            send_audio_reply(job, reply)

    if status == "blocked" and not handoff:
        if result.get("blocked_category") not in OFFENSE_CATEGORIES:
            return "blocked"
        try:
            if agent.record_blocked(phone) >= agent.BLOCKED_LIMIT:
                agent.hand_to_person(phone, agent.AGENT_HANDOFF, agent.BLOCKED_NOTICE)
                return "blocked_handoff"
        except Exception:  # noqa: BLE001
            logger.error(format_exc())
        return "blocked"
    return "handoff" if handoff else "answered"


def handler(event, context):
    for record in event.get("Records", []):
        try:
            job = json.loads(record.get("body") or "{}")
        except ValueError:
            # Malformed for good: retrying cannot fix it.
            logger.error("Agent job %s is not JSON", record.get("messageId"))
            continue
        if not isinstance(job, dict) or not job.get("phone") or not job.get("session_id"):
            logger.error("Agent job %s has no phone or session", record.get("messageId"))
            continue
        outcome = process(job)
        logger.info("Agent job for %s: %s", job["phone"][-4:], outcome)
    return {"status": "processed"}
