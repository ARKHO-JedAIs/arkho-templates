"""The conversations and messages tables of the web chat.

Conversations: one item per user and chat, keyed by ``user_id`` (the Cognito
``sub``) + ``chat_id`` (a UUID the browser makes). It carries the list summary
(``title``, ``last_message``, ``last_message_at``) and what the AI agent keeps
per chat (``agent_session_id`` / ``agent_session_at``). A reserved sort key,
``PROFILE_KEY``, holds what the agent keeps per *user* (the hourly counter), so
opening many chats does not multiply the limit; it is never listed.

Messages: keyed by ``conversation_id`` (``<user_id>#<chat_id>``) + ``date``
(ISO-8601 UTC with milliseconds, so two messages in the same second do not
overwrite each other). ``role`` is ``user`` or ``agent``; ``type`` is ``text``,
``image``, ``file`` or ``audio``.

Every function takes the ``user_id`` the Lambda read from the token, never from
the request, so a user only reaches their own rows.
"""
import os
import re
import uuid
from datetime import datetime, timezone
from decimal import Decimal

import boto3
from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError

CONVERSATIONS_TABLE_NAME = os.environ.get("CHAT_CONVERSATIONS_TABLE_NAME", "")
MESSAGES_TABLE_NAME = os.environ.get("CHAT_MESSAGES_TABLE_NAME", "")

USER = "user"
AGENT = "agent"
SENT = "sent"
FAILED = "failed"

# The user's own counters live next to their chats under this sort key.
PROFILE_KEY = "#profile"
CHAT_ID_PATTERN = re.compile(r"^[A-Za-z0-9-]{8,64}$")

TITLE_MAX_CHARS = 60
DEFAULT_TITLE = "Nueva conversación"
MAX_CONVERSATIONS = 200
MESSAGES_PAGE_SIZE = 50
MAX_PAGE_SIZE = 100

# Index of the messages by id (updates of one message, ownership checks).
MESSAGE_ID_INDEX = "by-message-id"

_dynamodb = boto3.resource("dynamodb")
conversations_table = _dynamodb.Table(CONVERSATIONS_TABLE_NAME) if CONVERSATIONS_TABLE_NAME else None
messages_table = _dynamodb.Table(MESSAGES_TABLE_NAME) if MESSAGES_TABLE_NAME else None


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def new_message_id() -> str:
    return str(uuid.uuid4())


def _require(table, name: str):
    if table is None:
        raise ValueError(f"{name} is not configured")
    return table


def valid_chat_id(chat_id: str) -> bool:
    return bool(CHAT_ID_PATTERN.fullmatch(chat_id or ""))


def conversation_id(user_id: str, chat_id: str) -> str:
    return f"{user_id}#{chat_id}"


def clean_title(text: str) -> str:
    """The first words of a message as a chat title: one line, at most TITLE_MAX_CHARS."""
    title = " ".join(str(text or "").split())
    if len(title) > TITLE_MAX_CHARS:
        title = title[: TITLE_MAX_CHARS - 1].rstrip() + "…"
    return title or DEFAULT_TITLE


def to_dynamo(value):
    """``value`` with every float as a Decimal: the DynamoDB resource rejects floats."""
    if isinstance(value, bool):
        return value
    if isinstance(value, float):
        return Decimal(str(value))
    if isinstance(value, dict):
        return {key: to_dynamo(item) for key, item in value.items()}
    if isinstance(value, list):
        return [to_dynamo(item) for item in value]
    return value


def get_conversation(user_id: str, chat_id: str) -> dict:
    table = _require(conversations_table, "CHAT_CONVERSATIONS_TABLE_NAME")
    return table.get_item(Key={"user_id": user_id, "chat_id": chat_id}).get("Item", {})


def list_conversations(user_id: str, limit: int = MAX_CONVERSATIONS) -> list[dict]:
    """The user's chats, most recent first. Sorted here: a user has a handful, not thousands."""
    table = _require(conversations_table, "CHAT_CONVERSATIONS_TABLE_NAME")
    items: list[dict] = []
    kwargs: dict = {"KeyConditionExpression": Key("user_id").eq(user_id)}
    while True:
        response = table.query(**kwargs)
        items.extend(item for item in response.get("Items", []) if item.get("chat_id") != PROFILE_KEY)
        if "LastEvaluatedKey" not in response:
            break
        kwargs["ExclusiveStartKey"] = response["LastEvaluatedKey"]
    items.sort(key=lambda item: str(item.get("last_message_at", "")), reverse=True)
    return items[:limit]


def conversation_view(item: dict) -> dict:
    """A chat as the list shows it."""
    return {
        "id": item.get("chat_id", ""),
        "title": item.get("title") or DEFAULT_TITLE,
        "lastMessage": item.get("last_message", ""),
        "lastMessageAt": item.get("last_message_at", ""),
        "unread": False,
    }


def save_message(user_id: str, chat_id: str, role: str, message_type: str, text: str = "", **extra) -> dict:
    """Appends one message to the chat and returns the stored item."""
    table = _require(messages_table, "CHAT_MESSAGES_TABLE_NAME")
    item = {
        "conversation_id": conversation_id(user_id, chat_id),
        "date": now_iso(),
        "message_id": extra.pop("message_id", None) or new_message_id(),
        "user_id": user_id,
        "chat_id": chat_id,
        "role": role,
        "type": message_type,
        "status": extra.pop("status", SENT),
    }
    if text:
        item["message"] = text
    item.update({key: to_dynamo(value) for key, value in extra.items() if value not in (None, "")})
    table.put_item(Item=item)
    return item


def touch_conversation(message: dict) -> dict:
    """Updates the chat summary with ``message`` (creating the chat) and returns it.

    The title is the first user text the chat ever had; it never changes after.
    """
    table = _require(conversations_table, "CHAT_CONVERSATIONS_TABLE_NAME")
    preview = message.get("message") or {"image": "[Imagen]", "file": "[Archivo]", "audio": "[Audio]"}.get(
        message.get("type"), ""
    )
    names = {
        "#last_message": "last_message",
        "#last_message_at": "last_message_at",
        "#last_role": "last_role",
        "#title": "title",
        "#created_at": "created_at",
    }
    values = {
        ":last_message": " ".join(str(preview).split())[:200],
        ":last_message_at": message["date"],
        ":last_role": message["role"],
        ":title": clean_title(message.get("message") or "") if message["role"] == USER else DEFAULT_TITLE,
        ":created_at": message["date"],
    }
    expression = (
        "SET #last_message = :last_message, #last_message_at = :last_message_at, #last_role = :last_role, "
        "#title = if_not_exists(#title, :title), #created_at = if_not_exists(#created_at, :created_at)"
    )
    response = table.update_item(
        Key={"user_id": message["user_id"], "chat_id": message["chat_id"]},
        UpdateExpression=expression,
        ExpressionAttributeNames=names,
        ExpressionAttributeValues=values,
        ReturnValues="ALL_NEW",
    )
    return response.get("Attributes", {})


def set_title_if_default(user_id: str, chat_id: str, text: str) -> None:
    """Gives a chat that began with a file or a voice note the title of what was said (its transcript)."""
    title = clean_title(text)
    if title == DEFAULT_TITLE:
        return
    table = _require(conversations_table, "CHAT_CONVERSATIONS_TABLE_NAME")
    try:
        table.update_item(
            Key={"user_id": user_id, "chat_id": chat_id},
            UpdateExpression="SET #title = :title",
            ConditionExpression="#title = :default",
            ExpressionAttributeNames={"#title": "title"},
            ExpressionAttributeValues={":title": title, ":default": DEFAULT_TITLE},
        )
    except ClientError as error:
        if (getattr(error, "response", None) or {}).get("Error", {}).get("Code") != "ConditionalCheckFailedException":
            raise


def list_messages(user_id: str, chat_id: str, before: str | None = None, limit: int = MESSAGES_PAGE_SIZE) -> dict:
    """``{"messages": [...oldest first], "next_before": date | None}``: one page of the chat.

    Without ``before`` the newest page; with it, the page right before that date.
    """
    table = _require(messages_table, "CHAT_MESSAGES_TABLE_NAME")
    limit = min(max(int(limit), 1), MAX_PAGE_SIZE)
    condition = Key("conversation_id").eq(conversation_id(user_id, chat_id))
    if before:
        condition = condition & Key("date").lt(before)
    # One more than asked, to know whether there is an older page.
    response = table.query(KeyConditionExpression=condition, ScanIndexForward=False, Limit=limit + 1)
    items = response.get("Items", [])
    more = len(items) > limit
    page = list(reversed(items[:limit]))
    return {"messages": page, "next_before": page[0]["date"] if more and page else None}


def all_messages(user_id: str, chat_id: str) -> list[dict]:
    """Every message of the chat, oldest first (to delete it)."""
    table = _require(messages_table, "CHAT_MESSAGES_TABLE_NAME")
    items: list[dict] = []
    kwargs: dict = {"KeyConditionExpression": Key("conversation_id").eq(conversation_id(user_id, chat_id))}
    while True:
        response = table.query(**kwargs)
        items.extend(response.get("Items", []))
        if "LastEvaluatedKey" not in response:
            return items
        kwargs["ExclusiveStartKey"] = response["LastEvaluatedKey"]


def find_message_key(message_id: str) -> dict | None:
    """The table key of the message with this id, or None."""
    table = _require(messages_table, "CHAT_MESSAGES_TABLE_NAME")
    response = table.query(IndexName=MESSAGE_ID_INDEX, KeyConditionExpression=Key("message_id").eq(message_id), Limit=1)
    items = response.get("Items", [])
    if not items:
        return None
    return {"conversation_id": items[0]["conversation_id"], "date": items[0]["date"]}


def mark_message(message_id: str, **fields) -> dict | None:
    """Sets ``fields`` on the stored message with this id; None when it is unknown."""
    key = find_message_key(message_id)
    if key is None or not fields:
        return None
    table = _require(messages_table, "CHAT_MESSAGES_TABLE_NAME")
    names = {f"#{name}": name for name in fields}
    values = {f":{name}": to_dynamo(value) for name, value in fields.items()}
    expression = "SET " + ", ".join(f"#{name} = :{name}" for name in fields)
    return table.update_item(
        Key=key,
        UpdateExpression=expression,
        ExpressionAttributeNames=names,
        ExpressionAttributeValues=values,
        ReturnValues="ALL_NEW",
    ).get("Attributes")


def delete_conversation(user_id: str, chat_id: str) -> list[dict]:
    """Deletes the chat and its messages; returns the deleted messages (to remove their files)."""
    messages = all_messages(user_id, chat_id)
    table = _require(messages_table, "CHAT_MESSAGES_TABLE_NAME")
    with table.batch_writer() as batch:
        for item in messages:
            batch.delete_item(Key={"conversation_id": item["conversation_id"], "date": item["date"]})
    _require(conversations_table, "CHAT_CONVERSATIONS_TABLE_NAME").delete_item(
        Key={"user_id": user_id, "chat_id": chat_id}
    )
    return messages
