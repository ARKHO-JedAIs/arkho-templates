"""The question a customer gets when a conversation left with a person was idle, and what answering it does.

One place for the resolution so a customer's tap (ws-handler) and an operator
pressing the same button in the web (button-press) have exactly the same
effect. Nothing here decides who may answer: the callers do.
"""
import logging
from traceback import format_exc

from . import interactive, messaging, realtime, store

logger = logging.getLogger(__name__)

CHOOSE_ASSISTANT = "choose_assistant"
CHOOSE_PERSON = "choose_person"
CHOICES = (CHOOSE_ASSISTANT, CHOOSE_PERSON)
CHOICE_BODY = "Hace un rato que no conversamos. ¿Con quién prefieres seguir?"
CHOICE_BUTTONS = [
    {"id": CHOOSE_ASSISTANT, "title": "Asistente virtual"},
    {"id": CHOOSE_PERSON, "title": "Una persona"},
]
CHOICE_PERSON_ACK = "Listo, te seguirá atendiendo una persona."
CHOICE_ASKED_NOTICE = "Se preguntó al cliente si prefiere seguir con el asistente o con una persona"
CHOICE_ASSISTANT_NOTICE = "El cliente volvió con el Agente IA"
CHOICE_PERSON_NOTICE = "El cliente eligió seguir con una persona"
CUSTOMER_BY = "customer"


def notice(phone: str, kind: str, text: str) -> None:
    try:
        stored = store.save_notice(phone, kind, CUSTOMER_BY, text)
        realtime.publish(phone, realtime.CONVERSATION_EVENT, payload=stored, message=text)
    except Exception:  # noqa: BLE001
        logger.error(format_exc())


def announce_control(phone: str, conversation: dict) -> None:
    realtime.publish(phone, realtime.CONTROL_CHANGED, payload=store.conversation_view(conversation))
    realtime.announce_conversation(conversation)


def question_options() -> list[dict]:
    return interactive.stored_options({"buttons": CHOICE_BUTTONS})


def resolve(phone: str, choice: str, origination_phone_number_id: str | None = None) -> dict | None:
    """Ends the pending question with ``choice`` (anything else keeps the person) and returns the message to answer.

    None when no question was pending (a stale or forged answer changes
    nothing); otherwise the message that triggered the question, which is
    empty unless the assistant was chosen and there is one to answer. Choosing
    the person acknowledges it to the customer, as in WhatsApp.
    """
    pending = store.resolve_pending_choice(phone, assistant=choice == CHOOSE_ASSISTANT)
    if pending is None:
        return None
    announce_control(phone, store.get_conversation(phone))
    if choice == CHOOSE_ASSISTANT:
        notice(phone, store.ASSISTANT_RESUMED, CHOICE_ASSISTANT_NOTICE)
        return pending or {}
    if choice == CHOOSE_PERSON:
        sent_id = messaging.send_text(phone, CHOICE_PERSON_ACK, origination_phone_number_id or None)
        sent = store.save_message(
            phone,
            store.OUTBOUND,
            "text",
            CHOICE_PERSON_ACK,
            message_id=sent_id,
            sent_by="assistant",
            status="sent",
        )
        realtime.announce_message(realtime.MESSAGE_SENT, sent, store.touch_conversation(sent))
        notice(phone, store.CHOICE_PERSON, CHOICE_PERSON_NOTICE)
    return {}
