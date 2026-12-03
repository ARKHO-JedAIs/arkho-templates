"""The optional buttons, list and location of an agent answer, checked for WhatsApp.

The agent's answer may carry ``buttons``, ``list`` and ``location`` next to its
text (see src/agent/README.md). The worker does not trust them: this module
keeps only what WhatsApp accepts and drops the rest, so a bad offer degrades to
the plain text answer instead of a failed send.
"""
import math

MAX_BUTTONS = 3
MAX_BUTTON_ID_CHARS = 256
MAX_BUTTON_TITLE_CHARS = 20
MAX_BUTTON_BODY_CHARS = 1024
MAX_LIST_ROWS = 10
MAX_LIST_BODY_CHARS = 4096
MAX_LIST_BUTTON_CHARS = 20
MAX_ROW_ID_CHARS = 200
MAX_ROW_TITLE_CHARS = 24
MAX_ROW_DESCRIPTION_CHARS = 72
MAX_PLACE_CHARS = 1000

LOCATION_PLACEHOLDER = "[Ubicación]"


def _text(value) -> str:
    return " ".join(str(value or "").split())


def buttons(raw) -> list[dict]:
    """Up to three ``{id, title}`` with unique ids and titles; empty when none is valid."""
    result: list[dict] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        title = _text(item.get("title"))
        button_id = _text(item.get("id")) or title
        if not title or len(title) > MAX_BUTTON_TITLE_CHARS or len(button_id) > MAX_BUTTON_ID_CHARS:
            continue
        if any(b["id"] == button_id or b["title"] == title for b in result):
            continue
        result.append({"id": button_id, "title": title})
    return result[:MAX_BUTTONS]


def choice_list(raw) -> dict | None:
    """``{button, rows}`` of up to ten valid rows, or None."""
    if not isinstance(raw, dict):
        return None
    label = _text(raw.get("button"))
    if not label or len(label) > MAX_LIST_BUTTON_CHARS:
        return None
    rows: list[dict] = []
    for item in raw.get("rows") if isinstance(raw.get("rows"), list) else []:
        if not isinstance(item, dict):
            continue
        title = _text(item.get("title"))
        row_id = _text(item.get("id")) or title
        description = _text(item.get("description"))
        if not title or len(title) > MAX_ROW_TITLE_CHARS or len(row_id) > MAX_ROW_ID_CHARS:
            continue
        if len(description) > MAX_ROW_DESCRIPTION_CHARS or any(r["id"] == row_id or r["title"] == title for r in rows):
            continue
        rows.append({"id": row_id, "title": title, **({"description": description} if description else {})})
    return {"button": label, "rows": rows[:MAX_LIST_ROWS]} if rows else None


def location(raw) -> dict | None:
    """``{latitude, longitude, name?, address?}`` with real coordinates, or None."""
    if not isinstance(raw, dict):
        return None
    try:
        latitude, longitude = float(raw.get("latitude")), float(raw.get("longitude"))
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(latitude) and math.isfinite(longitude)):
        return None
    if not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
        return None
    place: dict = {"latitude": latitude, "longitude": longitude}
    for key in ("name", "address"):
        value = _text(raw.get(key))[:MAX_PLACE_CHARS]
        if value:
            place[key] = value
    return place


def offer(result: dict) -> dict:
    """The valid ``{"buttons": [...]}`` or ``{"list": {...}}`` of an answer (buttons win), else ``{}``."""
    valid_buttons = buttons(result.get("buttons"))
    if valid_buttons:
        return {"buttons": valid_buttons}
    valid_list = choice_list(result.get("list"))
    return {"list": valid_list} if valid_list else {}


def stored_text(body: str, labels: list[str]) -> str:
    """What the inbox shows for an interactive message: ``body [Label] [Label]``."""
    return " ".join([body, *(f"[{label}]" for label in labels)])


def stored_options(offer: dict) -> list[dict]:
    """The ``{id, title}`` of an offer's buttons or list rows, in order: what a later press is checked against."""
    rows = offer["buttons"] if "buttons" in offer else offer.get("list", {}).get("rows", [])
    return [{"id": row["id"], "title": row["title"]} for row in rows]


def with_button_options(item: dict | None) -> dict | None:
    """The message as the web gets it: the stored ``options`` exposed as ``buttonOptions`` (absent when none)."""
    if not item or "options" not in item:
        return item
    view = {key: value for key, value in item.items() if key != "options"}
    options = [
        {"id": str(option["id"]), "title": str(option["title"])}
        for option in item["options"] or []
        if isinstance(option, dict) and option.get("id") and option.get("title")
    ]
    if options:
        view["buttonOptions"] = options
    return view


def body_limit(kind: str) -> int:
    return MAX_BUTTON_BODY_CHARS if kind == "buttons" else MAX_LIST_BODY_CHARS
