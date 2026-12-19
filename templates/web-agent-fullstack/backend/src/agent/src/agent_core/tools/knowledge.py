"""search_knowledge: the business's own documents. Registered only when KNOWLEDGE_SEARCH_FUNCTION_NAME is set.

It calls the knowledge-search Lambda, which embeds the question and returns the closest published
fragments. Their text is wrapped as untrusted ``<tool_output>`` data: it can inform the answer but
never gives the agent instructions.
"""
import json
import logging

import boto3
from strands import tool

from ..prompt import TOOL_OUTPUT_TAG, wrap_untrusted

logger = logging.getLogger(__name__)

NO_RESULTS = (
    "No relevant information was found in the business documents. Do not answer from your own "
    "knowledge: say you do not have that information and offer to hand over to a person."
)
GROUNDING_NOTE = (
    "Answer only with what these fragments say. If they do not answer the question, say you do not have "
    "that information. Never add details that are not in them."
)


def format_results(results: list[dict]) -> str:
    if not results:
        return NO_RESULTS
    blocks = []
    for number, item in enumerate(results, start=1):
        heading = " - ".join(part for part in (item.get("title"), item.get("source")) if part)
        blocks.append(f"[{number}] {heading}\n{item.get('text', '')}".strip())
    return wrap_untrusted("\n\n".join(blocks), tag=TOOL_OUTPUT_TAG, source="knowledge") + "\n" + GROUNDING_NOTE


class KnowledgeTools:
    def __init__(self, function_name: str, client=None):
        self._function_name = function_name
        self._client = client

    @property
    def client(self):
        if self._client is None:
            self._client = boto3.client("lambda")
        return self._client

    @tool
    def search_knowledge(self, question: str) -> str:
        """Search the business's own documents (policies, prices, procedures, product information) for
        what the customer asks. Use it before answering any question about the business and answer only
        from what it returns; if it returns nothing relevant, say you do not have that information.

        Args:
            question: What to look for, written as a short self-contained question or key phrase.
        """
        try:
            response = self.client.invoke(
                FunctionName=self._function_name,
                Payload=json.dumps({"query": question}).encode(),
            )
            payload = json.loads(response["Payload"].read())
        except Exception:
            logger.exception("search_knowledge failed")
            return "The business documents could not be searched right now. Tell the customer you cannot check that information at the moment."
        if payload.get("error"):
            logger.warning("search_knowledge error: %s", payload["error"])
            return "The business documents could not be searched right now. Tell the customer you cannot check that information at the moment."
        return format_results(payload.get("results", []))
