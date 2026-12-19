"""The vector store the knowledge base searches. S3 Vectors is the default; pgvector is not implemented yet."""
import os
from dataclasses import dataclass, field
from typing import Protocol

import boto3

PUT_BATCH = 500
GET_BATCH = 100


@dataclass
class VectorRecord:
    key: str
    vector: list[float]
    metadata: dict = field(default_factory=dict)


@dataclass
class Hit:
    key: str
    score: float
    metadata: dict


class VectorStore(Protocol):
    def upsert(self, records: list[VectorRecord]) -> None: ...
    def delete(self, keys: list[str]) -> None: ...
    def query(self, vector: list[float], top_k: int, filter: dict | None = None) -> list[Hit]: ...
    def ping(self) -> bool: ...


class S3VectorsStore:
    def __init__(self, bucket: str, index: str, client=None):
        self.bucket = bucket
        self.index = index
        self._client = client

    @property
    def client(self):
        if self._client is None:
            self._client = boto3.client("s3vectors")
        return self._client

    def upsert(self, records: list[VectorRecord]) -> None:
        for start in range(0, len(records), PUT_BATCH):
            batch = records[start : start + PUT_BATCH]
            self.client.put_vectors(
                vectorBucketName=self.bucket,
                indexName=self.index,
                vectors=[{"key": r.key, "data": {"float32": r.vector}, "metadata": r.metadata} for r in batch],
            )

    def delete(self, keys: list[str]) -> None:
        for start in range(0, len(keys), PUT_BATCH):
            self.client.delete_vectors(
                vectorBucketName=self.bucket, indexName=self.index, keys=keys[start : start + PUT_BATCH]
            )

    def query(self, vector: list[float], top_k: int, filter: dict | None = None) -> list[Hit]:
        args = {
            "vectorBucketName": self.bucket,
            "indexName": self.index,
            "queryVector": {"float32": vector},
            "topK": top_k,
            "returnMetadata": True,
            "returnDistance": True,
        }
        if filter:
            args["filter"] = filter
        response = self.client.query_vectors(**args)
        # The index is cosine: the API returns a distance (0 = identical), so 1 - distance is the similarity.
        return [
            Hit(key=item["key"], score=1.0 - float(item.get("distance", 1.0)), metadata=item.get("metadata") or {})
            for item in response.get("vectors", [])
        ]

    def ping(self) -> bool:
        self.client.get_index(vectorBucketName=self.bucket, indexName=self.index)
        return True


def build_store() -> VectorStore:
    provider = os.environ.get("RAG_PROVIDER", "s3vectors")
    if provider == "s3vectors":
        return S3VectorsStore(os.environ["RAG_VECTOR_BUCKET"], os.environ["RAG_VECTOR_INDEX"])
    raise NotImplementedError(f"RAG_PROVIDER={provider} is not implemented yet")
