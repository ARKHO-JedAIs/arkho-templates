from traceback import format_exc

from botocore.exceptions import ClientError

from common import create_error_response, create_success_response, get_logger, with_cors
from common.whatsapp import agent, config, http, media, messaging, realtime, store

logger = get_logger(__name__)

MAX_MESSAGE_LENGTH = 4096
TEAM_SOURCE = "team"


def precondition_error(conversation: dict):
    """The error response for a conversation that cannot take a team message to the agent, else None."""
    if not conversation:
        return create_error_response("The conversation does not exist", 404, "NOT_FOUND")
    if (conversation.get("mode") or store.ASSISTANT_MODE) != store.ASSISTANT_MODE:
        return create_error_response("The conversation is with a person, not with the agent", 409, "NOT_ASSISTANT")
    if not conversation.get("held_at"):
        return create_error_response("Take the conversation first", 409, "NOT_TAKEN")
    if not store.window_open(conversation):
        return create_error_response(
            "The contact has not written in the last 24 hours: send a template instead",
            409,
            "WINDOW_CLOSED",
        )
    if not (agent.configured() and agent.enabled()):
        return create_error_response("The agent is switched off", 409, "AGENT_DISABLED")
    return None


@with_cors()
def handler(event, context):
    """POST /whatsapp/agent-message {phone, text}: a team member writes to the agent from the web.

    The conversation must be with the agent and held by the team. The text goes
    to the customer as a team message (like POST /whatsapp/messages) and is also
    queued for the agent as a message from the team, so the agent answers the
    customer in the same conversation. Team turns are not counted in the
    customer's hourly rate limit.
    """
    if not http.is_allowed(event, "whatsapp.reply"):
        return create_error_response("Your profile cannot use WhatsApp", 403, "FORBIDDEN")
    try:
        body = http.get_body(event)
        phone = messaging.normalize_phone(http.require_text(body, "phone", 32))
        text = http.require_text(body, "text", MAX_MESSAGE_LENGTH)
    except (http.BadRequest, ValueError) as error:
        return create_error_response(str(error), 422, "VALIDATION_ERROR")
    except config.ConfigurationError as error:
        return create_error_response(str(error), 409, "NOT_CONFIGURED")

    caller = http.get_caller(event)
    try:
        conversation = store.get_conversation(phone)
        failure = precondition_error(conversation)
        if failure:
            return failure
        message_id = messaging.send_text(phone, text)
    except config.ConfigurationError as error:
        return create_error_response(str(error), 409, "NOT_CONFIGURED")
    except ClientError as error:
        logger.error(format_exc())
        return create_error_response(
            f"WhatsApp rejected the message: {error.response['Error'].get('Message', '')}",
            502,
            "SOCIAL_MESSAGING_ERROR",
        )

    try:
        sent = store.save_message(
            phone,
            store.OUTBOUND,
            "text",
            text,
            message_id=message_id,
            sent_by="human",
            status="sent",
            sent_by_name=caller["email"] or caller["username"],
        )
        exposed = media.exposed(sent)
        realtime.announce_message(realtime.MESSAGE_SENT, exposed, store.touch_conversation(sent))
    except Exception:  # noqa: BLE001
        # Already delivered: a failed write must not make the caller resend it.
        logger.error(format_exc())
        exposed = {"message_id": message_id, "stored": False}

    try:
        session = agent.resolve_session(phone, message_id or "")
        agent.enqueue(
            {
                "phone": phone,
                "message_id": message_id or "",
                "text": text,
                "user_name": conversation.get("name", ""),
                "session_id": session["session_id"],
                "memory": session["memory"],
                "actor_id": agent.actor_id(phone),
                "source": TEAM_SOURCE,
            }
        )
    except Exception:  # noqa: BLE001
        # The customer already got the text: report that the agent will not follow up.
        logger.error(format_exc())
        return create_error_response("The message was sent but the agent could not be queued", 502, "AGENT_QUEUE_ERROR")
    return create_success_response(data=exposed)
