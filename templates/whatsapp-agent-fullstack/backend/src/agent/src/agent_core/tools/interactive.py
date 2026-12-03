"""offer_buttons, offer_list and share_location: optional interactive parts of the reply.

The tools do not send anything: they record, validated against WhatsApp's
limits, what agent-worker sends after (or instead of) the plain text. The
answer carries them as the optional ``buttons``, ``list`` and ``location``
keys (see the README). A tap or a pick reaches the agent as the user's next
message, with the button title or the row title as its text.
"""
import math

from strands import tool

MAX_BUTTONS = 3
MAX_BUTTON_ID_CHARS = 256
MAX_BUTTON_TITLE_CHARS = 20
MAX_LIST_ROWS = 10
MAX_LIST_BUTTON_CHARS = 20
MAX_ROW_ID_CHARS = 200
MAX_ROW_TITLE_CHARS = 24
MAX_ROW_DESCRIPTION_CHARS = 72
MAX_PLACE_CHARS = 200


def _clean(value) -> str:
    return " ".join(str(value or "").split())


class InvalidOffer(ValueError):
    """What the model asked for breaks a WhatsApp limit; the message tells it how to fix the call."""


def parse_buttons(raw) -> list[dict]:
    """``[{"id", "title"}]`` of 1 to 3 buttons, unique ids and titles; the id defaults to the title."""
    if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_BUTTONS:
        raise InvalidOffer(f"Give between 1 and {MAX_BUTTONS} buttons.")
    buttons: list[dict] = []
    for item in raw:
        if not isinstance(item, dict):
            raise InvalidOffer("Each button is an object with a title and an optional id.")
        title = _clean(item.get("title"))
        button_id = _clean(item.get("id")) or title
        if not title or len(title) > MAX_BUTTON_TITLE_CHARS:
            raise InvalidOffer(f"A button title must have 1 to {MAX_BUTTON_TITLE_CHARS} characters: {title!r}.")
        if len(button_id) > MAX_BUTTON_ID_CHARS:
            raise InvalidOffer(f"A button id must have at most {MAX_BUTTON_ID_CHARS} characters.")
        if any(b["id"] == button_id or b["title"] == title for b in buttons):
            raise InvalidOffer("Button ids and titles must be different from each other.")
        buttons.append({"id": button_id, "title": title})
    return buttons


def parse_list(button, rows) -> dict:
    """``{"button", "rows": [{"id", "title", "description"?}]}`` of 1 to 10 rows."""
    label = _clean(button)
    if not label or len(label) > MAX_LIST_BUTTON_CHARS:
        raise InvalidOffer(f"The list button label must have 1 to {MAX_LIST_BUTTON_CHARS} characters.")
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_LIST_ROWS:
        raise InvalidOffer(f"Give between 1 and {MAX_LIST_ROWS} rows.")
    parsed: list[dict] = []
    for item in rows:
        if not isinstance(item, dict):
            raise InvalidOffer("Each row is an object with a title, an optional id and an optional description.")
        title = _clean(item.get("title"))
        row_id = _clean(item.get("id")) or title
        description = _clean(item.get("description"))
        if not title or len(title) > MAX_ROW_TITLE_CHARS:
            raise InvalidOffer(f"A row title must have 1 to {MAX_ROW_TITLE_CHARS} characters: {title!r}.")
        if len(row_id) > MAX_ROW_ID_CHARS:
            raise InvalidOffer(f"A row id must have at most {MAX_ROW_ID_CHARS} characters.")
        if len(description) > MAX_ROW_DESCRIPTION_CHARS:
            raise InvalidOffer(f"A row description must have at most {MAX_ROW_DESCRIPTION_CHARS} characters.")
        if any(r["id"] == row_id or r["title"] == title for r in parsed):
            raise InvalidOffer("Row ids and titles must be different from each other.")
        row = {"id": row_id, "title": title}
        if description:
            row["description"] = description
        parsed.append(row)
    return {"button": label, "rows": parsed}


def parse_location(latitude, longitude, name="", address="") -> dict:
    """``{"latitude", "longitude", "name"?, "address"?}``; the coordinates must be real."""
    try:
        lat, lon = float(latitude), float(longitude)
    except (TypeError, ValueError):
        raise InvalidOffer("Latitude and longitude must be numbers.") from None
    if not (math.isfinite(lat) and math.isfinite(lon)) or not -90 <= lat <= 90 or not -180 <= lon <= 180:
        raise InvalidOffer("Latitude must be between -90 and 90 and longitude between -180 and 180.")
    location: dict = {"latitude": lat, "longitude": lon}
    for key, value in (("name", name), ("address", address)):
        text = _clean(value)[:MAX_PLACE_CHARS]
        if text:
            location[key] = text
    return location


class InteractiveTools:
    """Bound to one request: collects what the answer offers on top of its text."""

    def __init__(self):
        self.buttons: list[dict] = []
        self.list: dict | None = None
        self.location: dict | None = None

    @tool
    def offer_buttons(self, buttons: list[dict]) -> str:
        """Show the user up to 3 quick-reply buttons under your answer, so they can pick with one tap. Use it
        only when the next step is a short choice (for example confirming, or picking one of 2 or 3 options).
        Your answer text is shown above the buttons, so do not repeat the options in it. The user's tap
        arrives as their next message, with the button title as its text, so write each title as a clear
        short phrase.

        Args:
            buttons: 1 to 3 items, each with "title" (at most 20 characters) and optionally "id" (at most 256 characters).
        """
        try:
            parsed = parse_buttons(buttons)
        except InvalidOffer as error:
            return f"Buttons not offered: {error}"
        self.buttons, self.list = parsed, None
        return "Done: the buttons will be shown under your answer. Write the answer text now; do not list the options again."

    @tool
    def offer_list(self, button_label: str, rows: list[dict]) -> str:
        """Show the user a list of up to 10 options they can open and pick from. Use it instead of
        offer_buttons when there are more than 3 options. Your answer text is shown above it, so do not repeat
        the options in it. The pick arrives as the user's next message, with the row title as its text.

        Args:
            button_label: Text of the button that opens the list (at most 20 characters), for example "Ver opciones".
            rows: 1 to 10 items, each with "title" (at most 24 characters), optionally "description" (at most 72 characters) and "id" (at most 200 characters).
        """
        try:
            parsed = parse_list(button_label, rows)
        except InvalidOffer as error:
            return f"List not offered: {error}"
        self.list, self.buttons = parsed, []
        return "Done: the list will be shown with your answer. Write the answer text now; do not list the options again."

    @tool
    def share_location(self, latitude: float, longitude: float, name: str = "", address: str = "") -> str:
        """Send the user a map pin with a place (for example a branch or a meeting point) after your answer.
        Use only coordinates that come from your instructions or a tool result, never invented ones.

        Args:
            latitude: Latitude in decimal degrees (-90 to 90).
            longitude: Longitude in decimal degrees (-180 to 180).
            name: Optional name of the place.
            address: Optional address of the place.
        """
        try:
            self.location = parse_location(latitude, longitude, name, address)
        except InvalidOffer as error:
            return f"Location not shared: {error}"
        return "Done: the location pin will be sent after your answer."

    def texts(self) -> str:
        """Every text the user would read in the offer, for the output check."""
        parts = [b["title"] for b in self.buttons]
        if self.list:
            parts.append(self.list["button"])
            parts.extend(f"{r['title']} {r.get('description', '')}" for r in self.list["rows"])
        if self.location:
            parts.extend((self.location.get("name", ""), self.location.get("address", "")))
        return " ".join(parts)

    def extras(self) -> dict:
        """The optional keys of the answer: ``buttons``, ``list``, ``location`` (only those offered)."""
        extras: dict = {}
        if self.buttons:
            extras["buttons"] = self.buttons
        if self.list:
            extras["list"] = self.list
        if self.location:
            extras["location"] = self.location
        return extras
