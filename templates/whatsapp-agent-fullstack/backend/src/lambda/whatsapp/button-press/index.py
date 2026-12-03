import uuid
from traceback import format_exc

from botocore.exceptions import ClientError

from common import create_error_response, create_success_response, get_logger, with_cors
from common.whatsapp import agent, choice, config, http, messaging, realtime, store

logger = get_logger(__name__)

MAX_ID_LENGTH = 256
MAX_TITLE_IN_NOTICE = 40
MAX_NAME_IN_NOTICE = 80
WEB_BUTTON_SOURCE = "web_button"

MODE_CHANGED = "mode_changed"
AGENT_QUEUED = "agent_queued"
RECORDED = "recorded"


def precondition_error(conversation: dict, message: dict | None, option_id: str):
    """The error response for a press that cannot be applied, else None."""
    if not conversation:
        return create_error_response("The conversation does not exist", 404, "NOT_FOUND")
    if message is None:
        return create_error_response("The message does not exist in this conversation", 404, "NOT_FOUND")
    if message.get("direction") != store.OUTBOUND or message.get("type") != "interactive":
        return create_error_response("The message has no buttons to press", 409, "NOT_INTERACTIVE")
    if not any(option.get("id") == option_id for option in message.get("options") or []):
        return create_error_response("The message has no such option", 409, "UNKNOWN_OPTION")
    if not store.window_open(conversation):
        return create_error_response(
            "The contact has not written in the last 24 hours: send a template instead",
            409,
            "WINDOW_CLOSED",
        )
    return None


def notice_text(caller: dict, title: str) -> str:
    who = (caller["email"] or caller["username"] or "Un miembro del equipo")[:MAX_NAME_IN_NOTICE]
    return f"{who} pulsó «{title[:MAX_TITLE_IN_NOTICE]}» en nombre del cliente"


def queue_for_agent(conversation: dict, text: str, message_id: str) -> None:
    """Queues ``text`` as a customer message, outside the customer's hourly rate limit."""
    job = agent.build_job(
        {"phone": conversation["phone"], "message_id": message_id, "text": text, "name": conversation.get("name", "")}
    )
    job["source"] = WEB_BUTTON_SOURCE
    agent.enqueue(job)


def apply_press(conversation: dict, option_id: str, title: str) -> str:
    """What the press does, as if the customer had tapped it; returns the ``applied`` value."""
    phone = conversation["phone"]
    if option_id in choice.CHOICES:
        # A question that is not pending any more means nothing, as for a customer.
        if conversation.get("pending_choice") is not True:
            return RECORDED
        pending = choice.resolve(phone, option_id)
        if pending is None or option_id != choice.CHOOSE_ASSISTANT:
            return RECORDED
        if pending.get("text") and agent.configured() and agent.enabled():
            agent.enqueue(agent.build_job({"phone": phone, "message_id": "", "name": "", **pending}))
        return MODE_CHANGED
    if (conversation.get("mode") or store.ASSISTANT_MODE) == store.ASSISTANT_MODE and agent.configured() and agent.enabled():
        queue_for_agent(conversation, title, f"web-button-{uuid.uuid4().hex}")
        return AGENT_QUEUED
    return RECORDED


@with_cors()
def handler(event, context):
    """POST /whatsapp/button-press {phone, messageId, optionId}: an operator presses a button or list row of a message we sent.

    The effect is the one a customer's tap would have: nothing goes through
    WhatsApp for the tap itself and no customer message is stored. An internal
    notice records who pressed what. The option is looked up in what was stored
    when the message was sent, never taken from the body.
    """
    if not http.is_allowed(event, "whatsapp.reply"):
        return create_error_response("Your profile cannot use WhatsApp", 403, "FORBIDDEN")
    try:
        body = http.get_body(event)
        phone = messaging.normalize_phone(http.require_text(body, "phone", 32))
        message_id = http.require_text(body, "messageId", MAX_ID_LENGTH)
        option_id = http.require_text(body, "optionId", MAX_ID_LENGTH)
    except (http.BadRequest, ValueError) as error:
        return create_error_response(str(error), 422, "VALIDATION_ERROR")
    except config.ConfigurationError as error:
        return create_error_response(str(error), 409, "NOT_CONFIGURED")

    caller = http.get_caller(event)
    try:
        conversation = store.get_conversation(phone)
        message = store.get_message(phone, message_id) if conversation else None
        failure = precondition_error(conversation, message, option_id)
        if failure:
            return failure
        title = next(option["title"] for option in message["options"] if option["id"] == option_id)
        stored = store.save_notice(phone, store.BUTTON_PRESSED_WEB, caller["email"] or caller["username"], notice_text(caller, title))
        realtime.publish(phone, realtime.CONVERSATION_EVENT, payload=stored, message=stored.get("message"))
        logger.info(
            "Button pressed from the web by %s on ...%s: message %s option %s",
            caller["email"] or caller["username"],
            phone[-4:],
            message_id,
            option_id,
        )
        applied = apply_press(conversation, option_id, title)
    except config.ConfigurationError as error:
        return create_error_response(str(error), 409, "NOT_CONFIGURED")
    except ClientError as error:
        logger.error(format_exc())
        return create_error_response(
            f"The press could not be applied: {error.response['Error'].get('Message', '')}",
            502,
            "APPLY_ERROR",
        )
    return create_success_response(
        data={"notice": stored, "conversation": store.conversation_view(store.get_conversation(phone)), "applied": applied}
    )
