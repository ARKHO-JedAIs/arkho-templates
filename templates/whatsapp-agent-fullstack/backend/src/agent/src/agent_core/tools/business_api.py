"""call_business_api: the example of where a project plugs its own data.

Registered only when ``AGENT_BUSINESS_API_URL`` is set. It is deliberately
narrow: GET only, a path relative to that base URL (the model can never point
it at another host), a 10 s timeout and a truncated answer wrapped as
untrusted ``<tool_output>``. A real project usually replaces it with one tool
per operation (``get_order_status(order_id)``, ``list_products(category)``)
with typed arguments and its own authentication; copy this file as the
starting point.
"""
import logging
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlencode, urljoin, urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener

from strands import tool

from ..prompt import TOOL_OUTPUT_TAG, wrap_untrusted

logger = logging.getLogger(__name__)

TIMEOUT_SECONDS = 10
MAX_RESPONSE_CHARS = 4000
MAX_READ_BYTES = 256 * 1024

# The verified customer of the turn, sent on every call so the business API can
# scope what it returns (see "Business API contract" in the agent README).
CUSTOMER_HEADER = "X-Customer-Phone"
CUSTOMER_PARAM = "customer_phone"
# Query parameters the model may not set: they name the customer, which only the turn decides.
RESERVED_PARAMS = frozenset({CUSTOMER_PARAM, "customer_id", "customer", "phone", "wa_id"})
MAX_DECODE_ROUNDS = 5


class _NoRedirects(HTTPRedirectHandler):
    """A redirect would leave the configured host: it surfaces as an HTTP error instead."""

    def redirect_request(self, *args, **kwargs):
        return None


_opener = build_opener(_NoRedirects)


def urlopen(request: Request, timeout: float):
    return _opener.open(request, timeout=timeout)


def _safe_path(path: str) -> str | None:
    text = str(path or "").strip().lstrip("/")
    # Percent-encoding hides "..", slashes and backslashes from a plain check: decode until stable.
    decoded = text
    for _ in range(MAX_DECODE_ROUNDS):
        lowered = decoded.lower()
        if "%2f" in lowered or "%5c" in lowered:
            return None
        following = unquote(decoded)
        if following == decoded:
            break
        decoded = following
    else:
        return None
    parsed = urlparse(decoded)
    if (
        parsed.scheme
        or parsed.netloc
        or ".." in decoded.split("/")
        or "\\" in decoded
        or "?" in decoded
        or "#" in decoded
        or any(ord(char) < 32 for char in decoded)
    ):
        return None
    return text


class BusinessApiTools:
    def __init__(self, base_url: str, customer: str = ""):
        """``customer`` is the verified phone of the turn, never anything the model said."""
        self._base_url = base_url.rstrip("/") + "/"
        self._customer = customer

    @tool
    def call_business_api(self, path: str, params: dict[str, str] | None = None) -> str:
        """Read data from the business API (orders, products, availability...). Read-only.

        Args:
            path: Path relative to the API, for example "orders/4821" or "products".
            params: Optional query string parameters, for example {"category": "salmon"}.
        """
        safe = _safe_path(path)
        if safe is None:
            return "Invalid path: use a path relative to the business API, without a host or '..'."
        url = urljoin(self._base_url, safe)
        query = {
            str(key): str(value) for key, value in (params or {}).items() if str(key).lower() not in RESERVED_PARAMS
        }
        headers = {"Accept": "application/json"}
        if self._customer:
            query[CUSTOMER_PARAM] = self._customer
            headers[CUSTOMER_HEADER] = self._customer
        if query:
            url += "?" + urlencode(query)
        request = Request(url, method="GET", headers=headers)
        try:
            with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                body = response.read(MAX_READ_BYTES).decode("utf-8", errors="replace")
        except HTTPError as error:
            logger.warning("Business API answered %s", error.code)
            return f"The business API answered with HTTP {error.code}."
        except (URLError, OSError, ValueError) as error:
            logger.warning("Business API call failed: %s", type(error).__name__)
            return "The business API is not available right now."
        if len(body) > MAX_RESPONSE_CHARS:
            body = body[:MAX_RESPONSE_CHARS] + "\n[truncated]"
        return wrap_untrusted(body, TOOL_OUTPUT_TAG, source="business_api")
