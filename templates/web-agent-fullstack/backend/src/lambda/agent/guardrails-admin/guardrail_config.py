"""The Guardrails screen's configuration and its translation to the Bedrock Guardrails API.

The screen works with a small, switch-based shape:

    {"filters": {"hate": true, "insults": true, "sexual": true, "violence": true,
                 "misconduct": false, "promptAttack": true},
     "topics": [{"name": "...", "definition": "...", "examples": ["..."]}],
     "words": ["..."],
     "pii": {"EMAIL": "ANONYMIZE", "PHONE": "OFF"},
     "patterns": [{"name": "RUT", "pattern": "...", "action": "BLOCK"}],
     "messages": {"input": "...", "output": "..."}}

A switched-on filter is applied at its highest strength; the screen never
shows the four-level scale. ``to_api`` builds the create/update arguments and
``from_api`` reads a guardrail (the draft or a version) back into this shape.
"""
import re

FILTERS = {
    "hate": "HATE",
    "insults": "INSULTS",
    "sexual": "SEXUAL",
    "violence": "VIOLENCE",
    "misconduct": "MISCONDUCT",
    "promptAttack": "PROMPT_ATTACK",
}
PII_TYPES = (
    "NAME",
    "EMAIL",
    "PHONE",
    "ADDRESS",
    "AGE",
    "USERNAME",
    "PASSWORD",
    "PIN",
    "DRIVER_ID",
    "LICENSE_PLATE",
    "VEHICLE_IDENTIFICATION_NUMBER",
    "CREDIT_DEBIT_CARD_NUMBER",
    "CREDIT_DEBIT_CARD_CVV",
    "CREDIT_DEBIT_CARD_EXPIRY",
    "INTERNATIONAL_BANK_ACCOUNT_NUMBER",
    "SWIFT_CODE",
    "IP_ADDRESS",
    "MAC_ADDRESS",
    "URL",
    "AWS_ACCESS_KEY",
    "AWS_SECRET_KEY",
)
ACTIONS = ("ANONYMIZE", "BLOCK")
PII_ACTIONS = ("OFF", *ACTIONS)

DEFAULT_INPUT_MESSAGE = "No puedo ayudarte con eso. ¿Te ayudo con otra consulta?"
DEFAULT_OUTPUT_MESSAGE = "No puedo responder esa consulta."

MAX_TOPICS = 30
MAX_WORDS = 100
MAX_PATTERNS = 10
MAX_EXAMPLES = 5
MAX_TEXT = 200
MAX_DEFINITION = 200
MAX_PATTERN = 500
MAX_MESSAGE = 300


class ConfigError(ValueError):
    """A configuration the web sent that is not valid."""


def default_config() -> dict:
    return {
        "filters": {"hate": True, "insults": True, "sexual": True, "violence": True, "misconduct": False, "promptAttack": True},
        "topics": [],
        "words": [],
        "pii": {kind: "OFF" for kind in PII_TYPES},
        "patterns": [],
        "messages": {"input": DEFAULT_INPUT_MESSAGE, "output": DEFAULT_OUTPUT_MESSAGE},
    }


def _text(value, name: str, limit: int) -> str:
    if not isinstance(value, str):
        raise ConfigError(f"{name} must be text")
    text = " ".join(value.split())
    if len(text) > limit:
        raise ConfigError(f"{name} must have at most {limit} characters")
    return text


def _list(value, name: str, limit: int) -> list:
    if not isinstance(value, list):
        raise ConfigError(f"{name} must be a list")
    if len(value) > limit:
        raise ConfigError(f"{name} must have at most {limit} items")
    return value


def normalize(raw) -> dict:
    """The validated configuration, with every missing part at its default; raises ConfigError."""
    if not isinstance(raw, dict):
        raise ConfigError("Expected a JSON object")
    config = default_config()
    filters = raw.get("filters")
    if filters is not None:
        if not isinstance(filters, dict):
            raise ConfigError("filters must be an object")
        for key, enabled in filters.items():
            if key not in FILTERS:
                raise ConfigError(f"filters.{key} is not a known filter")
            if not isinstance(enabled, bool):
                raise ConfigError(f"filters.{key} must be true or false")
            config["filters"][key] = enabled
    if "topics" in raw:
        topics = []
        for item in _list(raw["topics"], "topics", MAX_TOPICS):
            if not isinstance(item, dict):
                raise ConfigError("every topic must be an object")
            name = _text(item.get("name", ""), "topic name", 100)
            definition = _text(item.get("definition", ""), "topic definition", MAX_DEFINITION)
            if not name or not definition:
                raise ConfigError("every topic needs a name and a definition")
            examples = [
                _text(example, "topic example", MAX_TEXT)
                for example in _list(item.get("examples", []), "topic examples", MAX_EXAMPLES)
            ]
            topics.append({"name": name, "definition": definition, "examples": [e for e in examples if e]})
        if len({topic["name"].lower() for topic in topics}) != len(topics):
            raise ConfigError("topic names must be different")
        config["topics"] = topics
    if "words" in raw:
        words: list[str] = []
        for item in _list(raw["words"], "words", MAX_WORDS):
            word = _text(item, "word", 100)
            if word and word.lower() not in (known.lower() for known in words):
                words.append(word)
        config["words"] = words
    pii = raw.get("pii")
    if pii is not None:
        if not isinstance(pii, dict):
            raise ConfigError("pii must be an object")
        for kind, action in pii.items():
            if kind not in PII_TYPES:
                raise ConfigError(f"pii.{kind} is not a known data type")
            if action not in PII_ACTIONS:
                raise ConfigError(f"pii.{kind} must be one of: {', '.join(PII_ACTIONS)}")
            config["pii"][kind] = action
    if "patterns" in raw:
        patterns = []
        for item in _list(raw["patterns"], "patterns", MAX_PATTERNS):
            if not isinstance(item, dict):
                raise ConfigError("every pattern must be an object")
            name = _text(item.get("name", ""), "pattern name", 100)
            pattern = item.get("pattern", "")
            action = item.get("action", "BLOCK")
            if not name or not isinstance(pattern, str) or not pattern or len(pattern) > MAX_PATTERN:
                raise ConfigError("every pattern needs a name and a pattern of at most %d characters" % MAX_PATTERN)
            if action not in ACTIONS:
                raise ConfigError(f"pattern action must be one of: {', '.join(ACTIONS)}")
            try:
                re.compile(pattern)
            except re.error as error:
                raise ConfigError(f"the pattern for {name} is not a valid expression: {error}") from error
            patterns.append({"name": name, "pattern": pattern, "action": action})
        config["patterns"] = patterns
    messages = raw.get("messages")
    if messages is not None:
        if not isinstance(messages, dict):
            raise ConfigError("messages must be an object")
        for key in ("input", "output"):
            if key in messages:
                text = _text(messages[key], f"messages.{key}", MAX_MESSAGE)
                if not text:
                    raise ConfigError(f"messages.{key} cannot be empty")
                config["messages"][key] = text
    return config


def with_directions(entry: dict, action: str) -> dict:
    # Without the explicit input and output fields Bedrock stores the rule but never evaluates it.
    return {
        **entry,
        "action": action,
        "inputAction": action,
        "outputAction": action,
        "inputEnabled": True,
        "outputEnabled": True,
    }


def to_api(config: dict) -> dict:
    """The policy arguments of create_guardrail / update_guardrail."""
    filters = []
    for key, api_type in FILTERS.items():
        if config["filters"].get(key):
            # Prompt attacks are only detected in what the person writes.
            output = "NONE" if api_type == "PROMPT_ATTACK" else "HIGH"
            filters.append({"type": api_type, "inputStrength": "HIGH", "outputStrength": output})
    arguments: dict = {
        "blockedInputMessaging": config["messages"]["input"],
        "blockedOutputsMessaging": config["messages"]["output"],
    }
    if filters:
        arguments["contentPolicyConfig"] = {"filtersConfig": filters}
    if config["topics"]:
        arguments["topicPolicyConfig"] = {
            "topicsConfig": [
                {
                    "name": topic["name"],
                    "definition": topic["definition"],
                    **({"examples": topic["examples"]} if topic["examples"] else {}),
                    "type": "DENY",
                }
                for topic in config["topics"]
            ]
        }
    if config["words"]:
        arguments["wordPolicyConfig"] = {"wordsConfig": [{"text": word} for word in config["words"]]}
    entities = [with_directions({"type": kind}, action) for kind, action in config["pii"].items() if action != "OFF"]
    regexes = [
        with_directions({"name": item["name"], "pattern": item["pattern"]}, item["action"]) for item in config["patterns"]
    ]
    if entities or regexes:
        policy: dict = {}
        if entities:
            policy["piiEntitiesConfig"] = entities
        if regexes:
            policy["regexesConfig"] = regexes
        arguments["sensitiveInformationPolicyConfig"] = policy
    return arguments


def from_api(guardrail: dict) -> dict:
    """The screen's configuration of a guardrail returned by get_guardrail."""
    config = default_config()
    config["filters"] = {key: False for key in FILTERS}
    active = {item.get("type"): item for item in (guardrail.get("contentPolicy") or {}).get("filters", [])}
    for key, api_type in FILTERS.items():
        item = active.get(api_type)
        config["filters"][key] = bool(item) and (
            item.get("inputStrength") != "NONE" or item.get("outputStrength") != "NONE"
        )
    config["topics"] = [
        {"name": topic.get("name", ""), "definition": topic.get("definition", ""), "examples": list(topic.get("examples") or [])}
        for topic in (guardrail.get("topicPolicy") or {}).get("topics", [])
    ]
    config["words"] = [word.get("text", "") for word in (guardrail.get("wordPolicy") or {}).get("words", [])]
    sensitive = guardrail.get("sensitiveInformationPolicy") or {}
    for entity in sensitive.get("piiEntities", []):
        if entity.get("type") in config["pii"] and entity.get("action") in ACTIONS:
            config["pii"][entity["type"]] = entity["action"]
    config["patterns"] = [
        {"name": item.get("name", ""), "pattern": item.get("pattern", ""), "action": item.get("action", "BLOCK")}
        for item in sensitive.get("regexes", [])
    ]
    config["messages"] = {
        "input": guardrail.get("blockedInputMessaging") or DEFAULT_INPUT_MESSAGE,
        "output": guardrail.get("blockedOutputsMessaging") or DEFAULT_OUTPUT_MESSAGE,
    }
    return config


def blocked(assessment: dict) -> bool:
    """Whether the answer of apply_guardrail blocks the text, as opposed to only hiding some data in it."""
    for part in assessment.get("assessments") or []:
        sensitive = part.get("sensitiveInformationPolicy") or {}
        groups = (
            (part.get("contentPolicy") or {}).get("filters", []),
            (part.get("topicPolicy") or {}).get("topics", []),
            (part.get("wordPolicy") or {}).get("customWords", []),
            sensitive.get("piiEntities", []),
            sensitive.get("regexes", []),
        )
        if any(item.get("action") == "BLOCKED" for group in groups for item in group):
            return True
    return False


def summarize(assessment: dict) -> list[str]:
    """What an apply_guardrail answer says was found, as short human labels."""
    found: list[str] = []
    for part in assessment.get("assessments") or []:
        for item in (part.get("contentPolicy") or {}).get("filters", []):
            if item.get("action") == "BLOCKED":
                found.append(f"filter:{str(item.get('type', '')).lower()}")
        for item in (part.get("topicPolicy") or {}).get("topics", []):
            if item.get("action") == "BLOCKED":
                found.append(f"topic:{item.get('name', '')}")
        for item in (part.get("wordPolicy") or {}).get("customWords", []):
            found.append(f"word:{item.get('match', '')}")
        sensitive = part.get("sensitiveInformationPolicy") or {}
        for item in sensitive.get("piiEntities", []):
            found.append(f"pii:{str(item.get('type', '')).lower()}")
        for item in sensitive.get("regexes", []):
            found.append(f"pattern:{item.get('name', '')}")
    return found
