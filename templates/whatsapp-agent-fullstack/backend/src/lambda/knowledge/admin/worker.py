"""knowledge-worker: reads a file or structures a section, one SQS message at a time.

Messages: {"type": "extract", "documentId", "version"} and
          {"type": "section", "documentId", "version", "sectionId", "mode"}.
Errors a person can act on are saved on the document or the section by the service; only the
unexpected ones reach the dead-letter queue.
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "vendor"))

from common import get_logger  # noqa: E402
from common.knowledge import service  # noqa: E402

logger = get_logger(__name__)

_state: dict = {}


def get_knowledge() -> service.Knowledge:
    if "kn" not in _state:
        _state["kn"] = service.Knowledge(service.build_deps_from_env())
    return _state["kn"]


def handle(message: dict) -> None:
    kn = get_knowledge()
    kind = message.get("type")
    if kind == "extract":
        kn.run_extraction(message["documentId"], int(message["version"]))
    elif kind == "section":
        mode = message.get("mode") if message.get("mode") in service.MODES else "literal"
        kn.process_section(message["documentId"], int(message["version"]), message["sectionId"], mode)
    else:
        logger.warning("Unknown knowledge message", extra={"type": str(kind)})


def handler(event, context):
    for record in event.get("Records", []):
        try:
            message = json.loads(record["body"])
        except (KeyError, json.JSONDecodeError):
            logger.warning("Unreadable knowledge message")
            continue
        logger.info("Knowledge job", extra={"type": message.get("type"), "document": message.get("documentId")})
        handle(message)
    return {"ok": True}
