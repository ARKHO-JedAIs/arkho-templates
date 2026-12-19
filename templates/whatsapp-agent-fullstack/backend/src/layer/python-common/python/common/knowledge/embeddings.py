"""Text to vector with Amazon Titan Text Embeddings v2 (1024 dimensions, normalized)."""
import json
import os
from typing import Protocol

import boto3

MAX_INPUT_CHARS = 20000


class Embedder(Protocol):
    def embed(self, text: str) -> list[float]: ...


class BedrockEmbedder:
    def __init__(self, model_id: str | None = None, dimension: int | None = None, client=None):
        self.model_id = model_id or os.environ["RAG_EMBEDDING_MODEL_ID"]
        self.dimension = dimension or int(os.environ.get("RAG_EMBEDDING_DIMENSION", "1024"))
        self._client = client

    @property
    def client(self):
        if self._client is None:
            self._client = boto3.client("bedrock-runtime")
        return self._client

    def embed(self, text: str) -> list[float]:
        text = (text or "").strip()
        if not text:
            raise ValueError("Cannot embed empty text")
        body = {"inputText": text[:MAX_INPUT_CHARS], "dimensions": self.dimension, "normalize": True}
        response = self.client.invoke_model(
            modelId=self.model_id,
            body=json.dumps(body),
            accept="application/json",
            contentType="application/json",
        )
        vector = json.loads(response["body"].read())["embedding"]
        if len(vector) != self.dimension:
            raise ValueError(f"Embedding has {len(vector)} dimensions, expected {self.dimension}")
        return vector
