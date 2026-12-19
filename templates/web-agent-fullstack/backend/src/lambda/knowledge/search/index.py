"""knowledge-search: closest published fragments for a question. Invoked directly by the agent's search_knowledge tool.

Input  {"query": str, "topK"?: int, "minScore"?: float}
Output {"results": [{"text", "title", "source", "score"}]}  (never a made-up answer: only stored text)
"""
import os
import time

from common import get_logger
from common.knowledge import BedrockEmbedder, build_store

logger = get_logger(__name__)

MAX_QUERY_CHARS = 1000
MAX_TOP_K = 20

_state: dict = {}
_settings_cache: list = []
SETTINGS_CACHE_SECONDS = 60


def _saved_settings() -> dict:
    """The search settings saved from the Conocimiento tab (topK, minScore, citeSources); empty when there are none."""
    table_name = os.environ.get("KNOWLEDGE_TABLE")
    if not table_name:
        return {}
    if _settings_cache and time.monotonic() - _settings_cache[0] < SETTINGS_CACHE_SECONDS:
        return _settings_cache[1]
    saved: dict = {}
    try:
        import boto3

        item = boto3.resource("dynamodb").Table(table_name).get_item(Key={"pk": "SETTINGS", "sk": "SETTINGS"}).get("Item") or {}
        saved = {key: item[key] for key in ("topK", "minScore", "citeSources") if key in item}
    except Exception:  # noqa: BLE001 - the environment defaults are the fallback
        logger.exception("Could not read the saved search settings")
    _settings_cache[:] = [time.monotonic(), saved]
    return saved


def _components():
    if not _state:
        if os.environ.get("RAG_PROVIDER") == "pgvector":
            from common.knowledge.factory import make_store_from_env

            _state["store"] = make_store_from_env()
        else:
            _state["store"] = build_store()
        _state["embedder"] = BedrockEmbedder()
    return _state["store"], _state["embedder"]


def _number(value, default, cast, low, high):
    try:
        return min(max(cast(value), low), high)
    except (TypeError, ValueError):
        return default


def search(query: str, top_k: int, min_score: float, store=None, embedder=None, cite_sources: bool = True) -> list[dict]:
    if store is None or embedder is None:
        store, embedder = _components()
    hits = store.query(embedder.embed(query), top_k)
    return [
        {
            "text": hit.metadata.get("text", ""),
            "title": hit.metadata.get("title", ""),
            "source": hit.metadata.get("source", "") if cite_sources else "",
            "score": round(hit.score, 4),
        }
        for hit in hits
        if hit.score >= min_score and hit.metadata.get("text")
    ]


def handler(event, context):
    query = str((event or {}).get("query", "")).strip()[:MAX_QUERY_CHARS]
    if not query:
        return {"results": [], "error": "query is required"}
    saved = _saved_settings()
    default_top_k = int(saved.get("topK", os.environ.get("RAG_TOP_K", "5")))
    default_min = float(saved.get("minScore", os.environ.get("RAG_MIN_SCORE", "0.3")))
    top_k = _number(event.get("topK"), default_top_k, int, 1, MAX_TOP_K)
    min_score = _number(event.get("minScore"), default_min, float, 0.0, 1.0)
    try:
        results = search(query, top_k, min_score, cite_sources=bool(saved.get("citeSources", True)))
    except Exception:
        logger.exception("Knowledge search failed")
        return {"results": [], "error": "search_failed"}
    logger.info("Knowledge search", extra={"results": len(results), "top_k": top_k})
    return {"results": results}
