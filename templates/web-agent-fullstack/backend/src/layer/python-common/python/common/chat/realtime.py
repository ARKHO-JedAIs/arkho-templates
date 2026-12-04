"""Publishing realtime events to the AppSync API the front subscribes to.

The call is signed with the function's IAM role (SigV4), so no API key is
deployed, and it goes out with urllib so no extra layer is needed. Nothing is
stored by AppSync: an event only reaches whoever is subscribed at that moment,
which is why every event announces something already written to DynamoDB.

One channel per user (the subscription's ``id``): ``chat-<Cognito sub>``. A
subscription resolver on the API refuses any other id for the signed-in user
(ChatFactory), so nobody listens to someone else's chats. Events:

* ``agent_typing``   - ``{chatId}``: the worker took the message
* ``message``        - ``{chatId, message}``: a stored message (the web's ``Message``)
* ``message_failed`` - ``{chatId, messageId, reason}``: the agent could not answer
"""
import json
import logging
import os
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import boto3
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest

from . import messages

logger = logging.getLogger(__name__)

APPSYNC_GRAPHQL_URL = os.environ.get("APPSYNC_GRAPHQL_URL", "")
TIMEOUT_SECONDS = 5

CHANNEL_PREFIX = "chat-"
AGENT_TYPING = "agent_typing"
MESSAGE = "message"
MESSAGE_FAILED = "message_failed"

# AppSync sends subscribers only the fields this mutation selects: a field
# left out here (payload, message) reaches the web as null, and the web
# drops an event without its payload - live updates silently stop.
PUBLISH_EVENT = """
mutation PublishEvent($id: ID!, $type: String!, $message: String, $payload: AWSJSON) {
  publishEvent(id: $id, type: $type, message: $message, payload: $payload) {
    id
    type
    message
    payload
    timestamp
  }
}
"""

_session = boto3.Session()


def channel_for(user_id: str) -> str:
    return f"{CHANNEL_PREFIX}{user_id}"


def publish(channel: str, event_type: str, payload: dict | None = None, message: str | None = None) -> bool:
    """Publishes one event. Never raises: the exchange it announces already happened.

    Returns False when it could not be published (logged), so a caller that
    wants to can report it.
    """
    if not APPSYNC_GRAPHQL_URL:
        logger.warning("APPSYNC_GRAPHQL_URL is not set: %s not published", event_type)
        return False
    body = json.dumps(
        {
            "query": PUBLISH_EVENT,
            "variables": {
                "id": channel,
                "type": event_type,
                "message": message,
                # AWSJSON travels as a JSON string; default=str covers Decimal.
                "payload": json.dumps(payload, default=str) if payload is not None else None,
            },
        }
    ).encode("utf-8")
    try:
        signed = AWSRequest(
            method="POST",
            url=APPSYNC_GRAPHQL_URL,
            data=body,
            headers={"Content-Type": "application/json"},
        )
        SigV4Auth(_session.get_credentials().get_frozen_credentials(), "appsync", _session.region_name).add_auth(signed)
        request = Request(APPSYNC_GRAPHQL_URL, data=body, headers=dict(signed.headers), method="POST")
        with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            result = json.loads(response.read().decode("utf-8"))
        if result.get("errors"):
            logger.error("AppSync rejected %s: %s", event_type, json.dumps(result["errors"]))
            return False
    except (HTTPError, URLError, OSError, ValueError, AttributeError) as error:
        logger.error("Could not publish %s on %s: %s", event_type, channel, error)
        return False
    return True


def announce_message(item: dict) -> bool:
    """A stored message on its owner's channel, as the web's ``Message``."""
    view = messages.message_view(item)
    return publish(
        channel_for(item["user_id"]),
        MESSAGE,
        payload={"chatId": item["chat_id"], "message": view},
        message=view["text"][:200] or None,
    )


def announce_typing(user_id: str, chat_id: str) -> bool:
    return publish(channel_for(user_id), AGENT_TYPING, payload={"chatId": chat_id})


def announce_failed(user_id: str, chat_id: str, message_id: str, reason: str) -> bool:
    return publish(
        channel_for(user_id),
        MESSAGE_FAILED,
        payload={"chatId": chat_id, "messageId": message_id, "reason": reason},
    )
