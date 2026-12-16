"""Which inference parameters a Claude model accepts.

The 5.x Claude models on Bedrock reject temperature and topP with a ValidationException, so
callers add them only when the model still takes them.
"""
import re

NO_SAMPLING = re.compile(r"claude-(haiku|sonnet|opus)-5")


def accepts_sampling(model_id: str) -> bool:
    return not NO_SAMPLING.search(model_id or "")


def inference_config(model_id: str, max_tokens: int, temperature: float | None = None) -> dict:
    config: dict = {"maxTokens": max_tokens}
    if temperature is not None and accepts_sampling(model_id):
        config["temperature"] = temperature
    return config
