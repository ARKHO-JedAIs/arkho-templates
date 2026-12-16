"""Building the Strands agent: model, hooks and conversation window."""
import logging

from strands import Agent
from strands.agent.conversation_manager import SlidingWindowConversationManager
from strands.hooks import AfterModelCallEvent, BeforeInvocationEvent, BeforeToolCallEvent, HookProvider, HookRegistry
from strands.models import BedrockModel, CacheConfig

from .config import GuardrailPolicy, RuntimeConfig, accepts_sampling
from .safety import OutputChecker

logger = logging.getLogger(__name__)

WINDOW_SIZE = 20


def guardrail_arguments(policy: GuardrailPolicy | None) -> dict:
    """The BedrockModel arguments that apply the published guardrail version, or none.

    ``guardrail_latest_message`` makes Bedrock judge only the newest user
    message: without it a blocked message stays in the history and blocks every
    later turn. ``guardrail_redact_input`` also replaces it there. The stream
    is checked before it is released, so a blocked answer is never partly sent.
    """
    if policy is None or not policy.uses_guardrail:
        return {}
    return {
        "guardrail_id": policy.guardrail_id,
        "guardrail_version": policy.guardrail_version,
        "guardrail_latest_message": True,
        "guardrail_redact_input": True,
        "guardrail_stream_processing_mode": "sync",
    }


def build_model(config: RuntimeConfig, policy: GuardrailPolicy | None = None) -> BedrockModel:
    """CacheConfig "auto" only caches when Strands knows the model supports it (Claude on Bedrock)."""
    return BedrockModel(
        model_id=config.model_id,
        region_name=config.region,
        max_tokens=config.max_tokens,
        **({"temperature": config.temperature} if accepts_sampling(config.model_id) else {}),
        cache_config=CacheConfig(strategy="auto"),
        **guardrail_arguments(policy),
    )


class ToolLimitHook(HookProvider):
    """Caps the tool calls of one turn; the extra ones are cancelled with a note so the model answers."""

    def __init__(self, max_calls: int):
        self.max_calls = max_calls
        self.calls = 0

    def register_hooks(self, registry: HookRegistry, **kwargs) -> None:
        registry.add_callback(BeforeInvocationEvent, self._reset)
        registry.add_callback(BeforeToolCallEvent, self._count)

    def _reset(self, event: BeforeInvocationEvent) -> None:
        self.calls = 0

    def _count(self, event: BeforeToolCallEvent) -> None:
        self.calls += 1
        if self.calls > self.max_calls:
            event.cancel_tool = (
                "Tool call limit reached for this turn. Answer the user now with the information you already have."
            )


class OutputGuardHook(HookProvider):
    """Replaces a leaking model message before it is added to the history.

    It runs on AfterModelCallEvent, before the message is appended and before
    the session manager persists it, so a leak never reaches the memory either.
    The message is edited in place because the event exposes it read-only.
    """

    def __init__(self, checker: OutputChecker, refusal: str):
        self.checker = checker
        self.refusal = refusal
        self.leak_reason: str | None = None

    def register_hooks(self, registry: HookRegistry, **kwargs) -> None:
        registry.add_callback(AfterModelCallEvent, self._check)

    def _check(self, event: AfterModelCallEvent) -> None:
        if event.stop_response is None:
            return
        message = event.stop_response.message
        text = "".join(block.get("text", "") for block in message.get("content", []) if "text" in block)
        reason = self.checker.leak_reason(text)
        if reason is None:
            return
        self.leak_reason = reason
        logger.warning("Model output blocked: %s", reason)
        # Non-text blocks (a toolUse) stay so the event loop still sees the call it expects.
        message["content"] = [{"text": self.refusal}] + [
            block for block in message.get("content", []) if "text" not in block
        ]


def build_agent(
    config: RuntimeConfig, tools: list, session_manager=None, *, system_prompt, hooks=(), policy=None
) -> Agent:
    """``callback_handler=None`` because the default handler prints every token
    to stdout, which on AgentCore and Lambda is CloudWatch: the customers'
    messages and answers would end up in the logs."""
    return Agent(
        model=build_model(config, policy),
        system_prompt=system_prompt,
        tools=tools,
        callback_handler=None,
        session_manager=session_manager,
        conversation_manager=SlidingWindowConversationManager(window_size=WINDOW_SIZE, should_truncate_results=True),
        hooks=[ToolLimitHook(config.max_tool_iterations), *hooks],
    )
