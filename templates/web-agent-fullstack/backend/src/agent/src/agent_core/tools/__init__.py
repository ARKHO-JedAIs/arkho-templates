"""The tools of one request, bound to its settings."""
from dataclasses import dataclass

from ..config import AgentSettings, RuntimeConfig
from .business_api import BusinessApiTools
from .datetime_tool import DateTimeTools


@dataclass
class RequestTools:
    tools: list


def build_tools(config: RuntimeConfig, settings: AgentSettings) -> RequestTools:
    """The current date and time, plus the business API when AGENT_BUSINESS_API_URL is set."""
    tools: list = [DateTimeTools(settings.timezone).get_current_datetime]
    if config.business_api_url:
        tools.append(BusinessApiTools(config.business_api_url).call_business_api)
    return RequestTools(tools=tools)


__all__ = ["RequestTools", "build_tools"]
