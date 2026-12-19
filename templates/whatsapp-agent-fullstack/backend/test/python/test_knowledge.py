"""The knowledge base search: the S3 Vectors store, the embedder and the knowledge-search Lambda.
No AWS call: every client is a fake.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import importlib.util
import io
import json
import os
import unittest
from unittest import mock

import test_ws_handler as support
from common.knowledge import BedrockEmbedder, Hit, S3VectorsStore, VectorRecord, build_store

spec = importlib.util.spec_from_file_location(
    "knowledge_search", support.ROOT / "src" / "lambda" / "knowledge" / "search" / "index.py"
)
knowledge_search = importlib.util.module_from_spec(spec)
spec.loader.exec_module(knowledge_search)


class FakeS3Vectors:
    def __init__(self, vectors=None):
        self.put_calls = []
        self.delete_calls = []
        self.query_args = None
        self.vectors = vectors or []

    def put_vectors(self, **kwargs):
        self.put_calls.append(kwargs)

    def delete_vectors(self, **kwargs):
        self.delete_calls.append(kwargs)

    def query_vectors(self, **kwargs):
        self.query_args = kwargs
        return {"vectors": self.vectors}

    def get_index(self, **kwargs):
        return {"index": {}}


class StoreTest(unittest.TestCase):
    def test_upsert_batches_and_shapes_the_records(self):
        client = FakeS3Vectors()
        store = S3VectorsStore("bucket", "index", client=client)
        store.upsert([VectorRecord(f"k{i}", [0.1, 0.2], {"text": "t"}) for i in range(501)])
        self.assertEqual([len(call["vectors"]) for call in client.put_calls], [500, 1])
        first = client.put_calls[0]["vectors"][0]
        self.assertEqual(first, {"key": "k0", "data": {"float32": [0.1, 0.2]}, "metadata": {"text": "t"}})
        self.assertEqual(client.put_calls[0]["vectorBucketName"], "bucket")

    def test_delete_goes_by_key(self):
        client = FakeS3Vectors()
        S3VectorsStore("bucket", "index", client=client).delete(["a", "b"])
        self.assertEqual(client.delete_calls[0]["keys"], ["a", "b"])

    def test_query_turns_the_cosine_distance_into_a_similarity(self):
        client = FakeS3Vectors([{"key": "a", "distance": 0.25, "metadata": {"text": "hello"}}, {"key": "b"}])
        hits = S3VectorsStore("bucket", "index", client=client).query([1.0], 3)
        self.assertEqual(client.query_args["topK"], 3)
        self.assertEqual(client.query_args["queryVector"], {"float32": [1.0]})
        self.assertEqual(hits[0], Hit("a", 0.75, {"text": "hello"}))
        self.assertEqual(hits[1].score, 0.0)

    def test_ping_reads_the_index(self):
        self.assertTrue(S3VectorsStore("bucket", "index", client=FakeS3Vectors()).ping())

    def test_pgvector_is_not_implemented_yet(self):
        with mock.patch.dict(os.environ, {"RAG_PROVIDER": "pgvector"}):
            with self.assertRaises(NotImplementedError):
                build_store()


class EmbedderTest(unittest.TestCase):
    def client(self, vector):
        client = mock.MagicMock()
        client.invoke_model.return_value = {"body": io.BytesIO(json.dumps({"embedding": vector}).encode())}
        return client

    def test_asks_titan_for_a_normalized_vector_of_the_index_size(self):
        client = self.client([0.5, 0.5])
        vector = BedrockEmbedder("amazon.titan-embed-text-v2:0", 2, client=client).embed("  hola  ")
        self.assertEqual(vector, [0.5, 0.5])
        kwargs = client.invoke_model.call_args.kwargs
        self.assertEqual(json.loads(kwargs["body"]), {"inputText": "hola", "dimensions": 2, "normalize": True})

    def test_rejects_empty_text_and_a_wrong_size(self):
        with self.assertRaises(ValueError):
            BedrockEmbedder("m", 2, client=self.client([1, 2])).embed("   ")
        with self.assertRaises(ValueError):
            BedrockEmbedder("m", 3, client=self.client([1, 2])).embed("hola")


class FakeStore:
    def __init__(self, hits):
        self.hits = hits

    def query(self, vector, top_k, filter=None):
        return self.hits[:top_k]


class FakeEmbedder:
    def embed(self, text):
        return [1.0]


class SearchTest(unittest.TestCase):
    def hits(self):
        return [
            Hit("a#1#0", 0.9, {"text": "Horario: lunes a viernes de 9 a 18.", "title": "Horarios", "source": "politicas.pdf"}),
            Hit("a#1#1", 0.2, {"text": "Poco parecido", "title": "x", "source": "y"}),
            Hit("a#1#2", 0.8, {"title": "sin texto"}),
        ]

    def run_handler(self, event, hits=None):
        store, embedder = FakeStore(hits if hits is not None else self.hits()), FakeEmbedder()
        env = {"RAG_TOP_K": "5", "RAG_MIN_SCORE": "0.3"}
        with mock.patch.dict(os.environ, env), mock.patch.dict(knowledge_search._state, {"store": store, "embedder": embedder}):
            return knowledge_search.handler(event, None)

    def test_returns_only_stored_text_above_the_minimum_score(self):
        result = self.run_handler({"query": "horario"})
        self.assertEqual(
            result["results"],
            [{"text": "Horario: lunes a viernes de 9 a 18.", "title": "Horarios", "source": "politicas.pdf", "score": 0.9}],
        )

    def test_the_caller_can_tighten_the_limits(self):
        self.assertEqual(self.run_handler({"query": "x", "minScore": 0.95})["results"], [])

    def test_an_empty_question_is_refused(self):
        self.assertEqual(self.run_handler({"query": "  "})["error"], "query is required")

    def test_a_failing_store_returns_an_error_not_a_guess(self):
        class Broken:
            def query(self, *args, **kwargs):
                raise RuntimeError("boom")

        with mock.patch.dict(knowledge_search._state, {"store": Broken(), "embedder": FakeEmbedder()}):
            self.assertEqual(knowledge_search.handler({"query": "x"}, None), {"results": [], "error": "search_failed"})


if __name__ == "__main__":
    unittest.main()
