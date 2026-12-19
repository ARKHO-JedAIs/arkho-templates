"""The knowledge admin end to end with fakes for the table, bucket, queue, embedder, store and models.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import importlib.util
import json
import math
import sys
import unittest
from unittest import mock

import chat_support as support
from knowledge_fixtures import make_docx, make_pdf

ADMIN_DIR = support.ROOT / "src" / "lambda" / "knowledge" / "admin"
sys.path.insert(0, str(ADMIN_DIR / "vendor"))

from common import access  # noqa: E402
from common.knowledge import extract, service, structure  # noqa: E402
from common.knowledge.store import Hit  # noqa: E402


def load(name):
    spec = importlib.util.spec_from_file_location(f"knowledge_{name}", ADMIN_DIR / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


index = load("index")
worker = load("worker")


class FakeRepo:
    def __init__(self):
        self.items = {}

    def get(self, pk, sk):
        item = self.items.get((pk, sk))
        return json.loads(json.dumps(item)) if item else None

    def put(self, item):
        self.items[(item["pk"], item["sk"])] = json.loads(json.dumps({k: v for k, v in item.items() if v is not None}))

    def delete(self, pk, sk):
        self.items.pop((pk, sk), None)

    def query(self, pk, prefix=None):
        return [json.loads(json.dumps(v)) for (p, s), v in sorted(self.items.items()) if p == pk and (not prefix or s.startswith(prefix))]

    def increment(self, pk, sk, field, amount):
        item = self.items[(pk, sk)]
        item[field] = int(item.get(field, 0)) + amount
        return item[field]


class FakeBlobs:
    def __init__(self):
        self.objects = {}

    def put_text(self, key, text):
        self.objects[key] = text.encode("utf-8")

    def get_bytes(self, key):
        return self.objects[key]

    def get_text(self, key):
        return self.objects[key].decode("utf-8")

    def size(self, key):
        return len(self.objects[key]) if key in self.objects else None

    def delete(self, key):
        self.objects.pop(key, None)

    def delete_prefix(self, prefix):
        for key in [k for k in self.objects if k.startswith(prefix)]:
            del self.objects[key]

    def presign_put(self, key, mime, size):
        return f"https://bucket.test/{key}?type={mime}&size={size}"


class FakeQueue:
    def __init__(self):
        self.messages = []

    def send(self, body):
        self.messages.append(body)


class FakeEmbedder:
    def embed(self, text):
        vector = [0.0] * 64
        for word in set(text.lower().replace(">", " ").split()):
            vector[sum(map(ord, word)) % 64] += 1.0
        norm = math.sqrt(sum(v * v for v in vector)) or 1.0
        return [v / norm for v in vector]


class FakeStore:
    def __init__(self):
        self.records = {}

    def upsert(self, records):
        for record in records:
            self.records[record.key] = record

    def delete(self, keys):
        for key in keys:
            self.records.pop(key, None)

    def query(self, vector, top_k, filter=None):
        hits = []
        for record in self.records.values():
            if filter and record.metadata.get("collectionId") not in filter["collectionId"]["$in"]:
                continue
            hits.append(Hit(record.key, sum(a * b for a, b in zip(vector, record.vector)), record.metadata))
        return sorted(hits, key=lambda h: -h.score)[:top_k]

    def ping(self):
        return True


class FakeLLM:
    """Groups all the blocks of a section in one fragment, or returns the ranges of ``plan``."""

    def __init__(self, plan=None):
        self.plan = plan
        self.calls = 0

    def generate(self, system, user, schema, max_tokens):
        self.calls += 1
        if self.plan:
            return {"fragments": self.plan}
        count = user.count("\n[B")
        return {"fragments": [{"from": 1, "to": count, "title": "Tema", "summary": "Resumen", "keywords": ["clave"], "questions": ["¿Pregunta?"]}]}


DOC_TEXT = """# Políticas

Intro.

## Despacho

Despachamos de lunes a viernes entre las 9:00 y las 18:00. El costo es $2.990 para la zona norte. Los pedidos sobre $50.000 tienen despacho gratis.

## Devoluciones

Tienes 10 días para devolver un producto. Escribe a soporte@empresa.cl con el código ORD-4521 y te responderemos pronto.
"""


class Base(unittest.TestCase):
    def setUp(self):
        self.repo, self.blobs, self.queue = FakeRepo(), FakeBlobs(), FakeQueue()
        self.store, self.llm = FakeStore(), FakeLLM()
        self.vision_calls = []
        self.deps = service.Deps(
            repo=self.repo,
            blobs=self.blobs,
            queue=self.queue,
            embedder=FakeEmbedder(),
            store=lambda: self.store,
            llm=lambda model_id: self.llm,
            vision=lambda data, fmt, name: self.vision_calls.append(fmt) or "# Leído\n\nTexto leído de una imagen escaneada con 5 cosas.",
            structuring_model_id="us.anthropic.claude-haiku-5-5",
            embedding_model_id="amazon.titan-embed-text-v2:0",
        )
        self.kn = service.Knowledge(self.deps)
        self.collection = self.kn.create_collection({"name": "Atención"})
        worker._state["kn"] = self.kn

    def run_queue(self):
        pending, self.queue.messages = self.queue.messages, []
        for body in pending:
            worker.handle(json.loads(body))

    def text_document(self, text=DOC_TEXT, title="Políticas", mode="literal"):
        return self.kn.create_document({"collectionId": self.collection["id"], "title": title, "kind": "text", "text": text, "mode": mode}, "tester")["document"]

    def process_all(self, doc):
        result = self.kn.request_process(doc["id"], {"sections": "all"})
        self.run_queue()
        return result

    def fragments(self, doc, section=None, state=None):
        return self.kn.list_fragments(doc["id"], section, state, None)

    def file_document(self, name, data, title="Archivo"):
        doc = self.kn.create_document({"collectionId": self.collection["id"], "title": title, "kind": "file", "fileName": name, "mimeType": "application/octet-stream", "size": max(len(data), 1)}, "t")["document"]
        self.blobs.objects[self.repo.get(f"DOC#{doc['id']}", "VER#0001")["s3Key"]] = data
        self.kn.file_uploaded(doc["id"])
        self.run_queue()
        return self.kn.get_document(doc["id"])["document"]


class CollectionsAndDocumentsTest(Base):
    def test_collection_crud_and_delete_rules(self):
        self.assertEqual(self.kn.list_collections()[0]["documentCount"], 0)
        updated = self.kn.update_collection(self.collection["id"], {"name": "Soporte", "instructions": "Solo para clientes"})
        self.assertEqual(updated["name"], "Soporte")
        self.text_document()
        self.assertEqual(self.kn.list_collections()[0]["documentCount"], 1)
        with self.assertRaises(service.ApiError) as raised:
            self.kn.delete_collection(self.collection["id"], False)
        self.assertEqual(raised.exception.status, 409)
        self.kn.delete_collection(self.collection["id"], True)
        self.assertEqual(self.kn.list_collections(), [])
        self.assertEqual(self.kn.list_documents(None), [])
        self.assertFalse(any(k.startswith("extracted/") for k in self.blobs.objects))

    def test_text_document_is_extracted_at_once_and_outlined(self):
        doc = self.text_document()
        self.assertEqual(doc["status"], "ready")
        self.assertEqual(doc["currentVersion"], 1)
        detail = self.kn.get_document(doc["id"])
        self.assertGreaterEqual(len(detail["sections"]), 1)
        self.assertEqual(detail["versions"][0]["version"], 1)
        self.assertGreater(self.kn.outline(doc["id"])["estimate"]["inputTokens"], 0)

    def test_file_document_goes_through_presigned_upload_and_the_queue(self):
        created = self.kn.create_document({"collectionId": self.collection["id"], "title": "Manual", "kind": "file", "fileName": "manual.docx", "mimeType": "application/vnd.x", "size": 1234}, "tester")
        doc = created["document"]
        self.assertEqual(doc["status"], "uploaded")
        self.assertEqual(created["upload"]["method"], "PUT")
        self.assertIn("size=1234", created["upload"]["url"])
        with self.assertRaises(service.ApiError) as raised:
            self.kn.file_uploaded(doc["id"])
        self.assertEqual(raised.exception.status, 409)
        key = self.repo.get(f"DOC#{doc['id']}", "VER#0001")["s3Key"]
        self.blobs.objects[key] = make_docx([("h1", "Manual"), ("p", "Texto del manual " * 40)])
        self.assertEqual(self.kn.file_uploaded(doc["id"])["status"], "extracting")
        self.run_queue()
        self.assertEqual(self.kn.get_document(doc["id"])["document"]["status"], "ready")

    def test_unreadable_file_ends_in_error_with_a_message(self):
        after = self.file_document("roto.docx", b"nope")
        self.assertEqual(after["status"], "error")
        self.assertIn("Word", after["error"])

    def test_validation(self):
        base = {"collectionId": self.collection["id"], "title": "x"}
        for body in (
            {**base, "kind": "video"},
            {**base, "kind": "file", "fileName": "a.exe", "mimeType": "a/b", "size": 5},
            {**base, "kind": "file", "fileName": "a.pdf", "mimeType": "a/b", "size": extract.MAX_FILE_BYTES + 1},
            {**base, "kind": "file", "fileName": "a.pdf", "mimeType": "bad", "size": 5},
            {**base, "kind": "text"},
            {**base, "kind": "text", "text": "x", "mode": "otro"},
            {"collectionId": "NOPE0000000", "title": "x", "kind": "text", "text": "x"},
        ):
            with self.assertRaises(service.ApiError, msg=str(body)):
                self.kn.create_document(body, "t")
        faq = self.kn.create_document({**base, "kind": "faq", "text": "sin formato"}, "t")["document"]
        self.assertEqual(faq["status"], "error")

    def test_faq_document_is_records_and_costs_nothing(self):
        doc = self.kn.create_document({"collectionId": self.collection["id"], "title": "FAQ", "kind": "faq", "text": "Q: ¿Horario?\nA: 9 a 18\n\nQ: ¿Envío?\nA: Gratis sobre $50.000"}, "t")["document"]
        self.assertEqual(doc["status"], "ready")
        self.assertEqual(self.kn.request_process(doc["id"], {"sections": "all"})["estimate"]["costUsd"], 0)
        self.run_queue()
        self.assertEqual(self.llm.calls, 0)
        fragments = self.fragments(doc)
        self.assertEqual([f["text"] for f in fragments], ["Q: ¿Horario?\nA: 9 a 18", "Q: ¿Envío?\nA: Gratis sobre $50.000"])
        self.assertEqual({f["state"] for f in fragments}, {"verified"})

    def test_csv_rows_become_one_fragment_each(self):
        doc = self.file_document("precios.csv", b"SKU;Nombre;Precio\nAB-12;Salmon;9990\nCD-34;Trucha;7990\n")
        self.assertEqual(doc["status"], "ready")
        self.process_all(doc)
        self.assertEqual([f["text"] for f in self.fragments(doc)], ["SKU: AB-12; Nombre: Salmon; Precio: 9990", "SKU: CD-34; Nombre: Trucha; Precio: 7990"])

    def test_update_and_delete_document(self):
        doc = self.text_document()
        updated = self.kn.update_document(doc["id"], {"title": "Nuevo", "tags": ["a"], "mode": "reformat", "enabled": False})
        self.assertEqual((updated["title"], updated["tags"], updated["mode"], updated["enabled"]), ("Nuevo", ["a"], "reformat", False))
        with self.assertRaises(service.ApiError):
            self.kn.update_document(doc["id"], {"mode": "x"})
        self.kn.delete_document(doc["id"])
        with self.assertRaises(service.ApiError) as raised:
            self.kn.get_document(doc["id"])
        self.assertEqual(raised.exception.status, 404)

    def test_vision_pdf_is_flagged(self):
        doc = self.file_document("scan.pdf", make_pdf([[""]]))
        self.assertEqual(self.vision_calls, ["pdf"])
        self.assertEqual(doc["extraction"], "vision")


class ProcessingTest(Base):
    def test_process_modes_and_states(self):
        long_text = "# Uno\n\n" + "Texto de relleno suficiente. " * 30 + "\n\n# Dos\n\n" + "Más texto de relleno suficiente. " * 30 + "\n\n# Tres\n\n" + "Final del documento con relleno. " * 30
        doc = self.text_document(long_text)
        sections = self.kn.outline(doc["id"])["sections"]
        self.assertEqual(len(sections), 3)
        self.assertEqual(self.kn.request_process(doc["id"], {"sections": "next:1"})["queued"], 1)
        self.assertEqual(self.kn.get_document(doc["id"])["sections"][0]["state"], "processing")
        self.assertEqual(self.llm.calls, 0)
        self.run_queue()
        self.assertEqual([s["state"] for s in self.kn.get_document(doc["id"])["sections"]], ["done", "pending", "pending"])
        self.assertEqual(self.kn.request_process(doc["id"], {"sections": "all"})["queued"], 2)
        self.run_queue()
        self.assertEqual(self.kn.get_document(doc["id"])["document"]["counts"]["verified"], 3)
        self.assertEqual(self.kn.request_process_section(doc["id"], sections[1]["id"])["queued"], 1)

    def test_bad_requests(self):
        doc = self.text_document()
        for spec in ("some", "next:0", ["s9999"], []):
            with self.assertRaises(service.ApiError, msg=str(spec)):
                self.kn.request_process(doc["id"], {"sections": spec})
        with self.assertRaises(service.ApiError):
            self.kn.request_process(doc["id"], {"sections": "all", "mode": "x"})

    def test_model_failure_marks_only_that_section(self):
        doc = self.text_document()
        self.llm = FakeLLM(plan=[{"from": 1, "to": 999}])
        self.process_all(doc)
        section = self.kn.get_document(doc["id"])["sections"][0]
        self.assertEqual(section["state"], "error")
        self.assertIn("modelo", section["error"])
        self.assertEqual(self.fragments(doc), [])
        self.llm = FakeLLM()
        self.process_all(doc)
        self.assertEqual(self.kn.get_document(doc["id"])["sections"][0]["state"], "done")

    def test_unexpected_crash_is_reported_without_details(self):
        doc = self.text_document()
        self.llm = mock.Mock(generate=mock.Mock(side_effect=RuntimeError("secret internals")))
        self.process_all(doc)
        section = self.kn.get_document(doc["id"])["sections"][0]
        self.assertEqual(section["state"], "error")
        self.assertNotIn("secret", section["error"])

    def test_reprocessing_replaces_drafts_but_never_approved_fragments(self):
        doc = self.text_document()
        self.process_all(doc)
        first_ids = [f["id"] for f in self.fragments(doc)]
        self.kn.request_process(doc["id"], {"sections": ["s0000"]})
        self.run_queue()
        self.assertNotEqual([f["id"] for f in self.fragments(doc)], first_ids)
        self.kn.approve_many({"documentId": doc["id"]})
        with self.assertRaises(service.ApiError) as raised:
            self.kn.request_process(doc["id"], {"sections": ["s0000"]})
        self.assertEqual(raised.exception.status, 409)

    def test_fragments_carry_text_span_checks_and_aids(self):
        doc = self.text_document()
        self.process_all(doc)
        fragment = self.fragments(doc)[0]
        self.assertEqual(fragment["text"], fragment["sourceText"])
        self.assertEqual(fragment["state"], "verified")
        self.assertEqual({c["type"] for c in fragment["checks"]}, {"numbers", "entities", "overlap", "size", "duplicate"})
        self.assertEqual(fragment["aids"]["keywords"], ["clave"])
        source = self.blobs.get_text(f"extracted/{doc['id']}/1.txt")
        self.assertEqual(source[fragment["sourceSpan"]["start"] : fragment["sourceSpan"]["end"]], fragment["text"])

    def test_reformat_mode_checks_the_rewrite_against_the_source(self):
        doc = self.text_document(mode="reformat")
        count = DOC_TEXT.count("\n\n") + 1
        good = {"from": 1, "to": 6, "title": "t", "summary": "", "keywords": [], "questions": [], "text": "Despachan de lunes a viernes, con un costo de $2.990 para el norte."}
        self.llm = FakeLLM(plan=[good])
        self.process_all(doc)
        fragment = self.fragments(doc)[0]
        self.assertEqual(fragment["text"], good["text"])
        self.assertEqual(fragment["sourceText"], DOC_TEXT.strip())
        self.assertNotEqual(fragment["state"], "blocked")
        self.assertGreater(count, 1)
        self.llm = FakeLLM(plan=[{**good, "text": "Despachan de lunes a viernes, con un costo de $1.990 para el norte."}])
        self.kn.request_process(doc["id"], {"sections": ["s0000"]})
        self.run_queue()
        self.assertEqual(self.fragments(doc)[0]["state"], "blocked")


class ReviewTest(Base):
    def ready(self):
        doc = self.text_document()
        self.process_all(doc)
        return doc, self.fragments(doc)[0]

    def test_tampered_price_is_blocked_and_cannot_be_approved_or_published(self):
        doc, fragment = self.ready()
        edited = self.kn.edit_fragment(fragment["id"], {"text": fragment["text"].replace("$2.990", "$1.990")})
        self.assertEqual(edited["state"], "blocked")
        self.assertTrue(edited["edited"])
        self.assertIn("1.990", next(c for c in edited["checks"] if c["type"] == "numbers")["detail"])
        with self.assertRaises(service.ApiError) as raised:
            self.kn.approve_fragment(fragment["id"])
        self.assertEqual(raised.exception.code, "FRAGMENT_BLOCKED")
        self.assertEqual(self.kn.approve_many({"ids": [fragment["id"]]})["approved"], 0)
        self.assertEqual(self.kn.approve_many({"documentId": doc["id"]})["approved"], 0)
        with self.assertRaises(service.ApiError) as raised:
            self.kn.publish(doc["id"])
        self.assertEqual(raised.exception.status, 409)
        self.assertEqual(self.store.records, {})

    def test_fixing_the_text_unblocks_it(self):
        _, fragment = self.ready()
        self.kn.edit_fragment(fragment["id"], {"text": fragment["text"] + " Cuesta $9.999."})
        fixed = self.kn.edit_fragment(fragment["id"], {"text": fragment["text"]})
        self.assertEqual(fixed["state"], "verified")

    def test_review_needs_explicit_approval_and_bulk_only_takes_green(self):
        doc, fragment = self.ready()
        edited = self.kn.edit_fragment(fragment["id"], {"text": fragment["text"] + " Además atendemos urgencias durante todo el fin de semana completo."})
        self.assertEqual(edited["state"], "review")
        self.assertEqual(self.kn.approve_many({"documentId": doc["id"]})["approved"], 0)
        self.assertEqual(self.kn.approve_many({"ids": [fragment["id"]]})["approved"], 1)
        self.assertEqual(self.fragments(doc)[0]["state"], "approved")
        self.assertEqual(self.kn.get_document(doc["id"])["document"]["counts"]["approved"], 1)

    def test_split_and_merge_keep_the_source_in_step(self):
        doc, fragment = self.ready()
        at = fragment["text"].index("Los pedidos")
        parts = self.kn.split_fragment(fragment["id"], {"at": at})["fragments"]
        self.assertEqual(len(self.fragments(doc)), 2)
        source = self.blobs.get_text(f"extracted/{doc['id']}/1.txt")
        for part in parts:
            span = part["sourceSpan"]
            self.assertEqual(source[span["start"] : span["end"]], part["sourceText"])
        merged = self.kn.merge_fragment(parts[0]["id"])
        self.assertEqual(len(self.fragments(doc)), 1)
        self.assertIn("Los pedidos", merged["text"])
        with self.assertRaises(service.ApiError):
            self.kn.merge_fragment(merged["id"])
        for bad in (0, len(merged["text"]), "x", -1):
            with self.assertRaises(service.ApiError):
                self.kn.split_fragment(merged["id"], {"at": bad})

    def test_delete_fragment_and_unknown_ids(self):
        doc, fragment = self.ready()
        self.kn.delete_fragment(fragment["id"])
        self.assertEqual(self.fragments(doc), [])
        for bad in ("nope", "A_B_C", f"{doc['id']}_9_ZZZZZZZZ"):
            with self.assertRaises(service.ApiError) as raised:
                self.kn.approve_fragment(bad)
            self.assertEqual(raised.exception.status, 404)

    def test_duplicate_fragment_texts_are_flagged(self):
        text = "Mismo texto repetido palabra por palabra en dos secciones distintas del documento. " * 8
        doc = self.text_document(f"# Repetido\n\n{text}\n\n# Repetido\n\n{text}", title="Duplicado")
        self.process_all(doc)
        self.assertIn("review", [f["state"] for f in self.fragments(doc)])


class PublishTest(Base):
    def published(self, text=DOC_TEXT, title="Políticas"):
        doc = self.text_document(text, title)
        self.process_all(doc)
        self.kn.approve_many({"documentId": doc["id"]})
        return doc, self.kn.publish(doc["id"])

    def test_only_approved_fragments_reach_the_store_with_deterministic_keys(self):
        doc = self.text_document()
        self.process_all(doc)
        self.assertEqual(self.store.records, {})
        with self.assertRaises(service.ApiError):
            self.kn.publish(doc["id"])
        self.kn.approve_many({"documentId": doc["id"]})
        self.assertEqual(self.store.records, {})
        result = self.kn.publish(doc["id"])
        self.assertEqual((result["published"], result["retired"]), (1, 0))
        key = next(iter(self.store.records))
        self.assertRegex(key, rf"^{doc['id']}#1#\d+$")
        record = self.store.records[key]
        self.assertEqual(record.metadata["documentTitle"], "Políticas")
        self.assertEqual(record.metadata["collectionId"], self.collection["id"])
        self.assertIn("Despachamos", record.metadata["text"])
        self.assertEqual(self.fragments(doc)[0]["state"], "published")
        self.assertEqual(result["document"]["counts"]["published"], 1)
        self.assertEqual(result["document"]["publishedVersion"], 1)

    def test_search_finds_published_text_and_respects_threshold_and_collection(self):
        self.published()
        found = self.kn.search({"query": "despachamos lunes viernes costo", "minScore": 0})
        self.assertEqual(found["results"][0]["documentTitle"], "Políticas")
        self.assertIn("$2.990", found["results"][0]["text"])
        self.assertEqual(found["thresholdUsed"], 0)
        self.assertEqual(self.kn.search({"query": "pizza napolitana", "minScore": 0.99})["results"], [])
        other = self.kn.create_collection({"name": "Otra"})
        self.assertEqual(self.kn.search({"query": "despachamos", "minScore": 0, "collections": [other["id"]]})["results"], [])
        for bad in ({"query": ""}, {"query": "x", "topK": 99}, {"query": "x", "minScore": 2}, {"query": "x", "collections": "a"}):
            with self.assertRaises(service.ApiError):
                self.kn.search(bad)

    def test_new_version_retires_the_old_one_in_the_same_step(self):
        doc, _ = self.published()
        old_key = next(iter(self.store.records))
        new = self.kn.new_version(doc["id"], {"text": DOC_TEXT.replace("$2.990", "$3.490")}, "tester")["document"]
        self.assertEqual((new["currentVersion"], new["status"]), (2, "ready"))
        self.assertIn(old_key, self.store.records)
        self.process_all(doc)
        self.kn.approve_many({"documentId": doc["id"]})
        result = self.kn.publish(doc["id"])
        self.assertEqual((result["published"], result["retired"]), (1, 1))
        self.assertNotIn(old_key, self.store.records)
        self.assertEqual(len(self.store.records), 1)
        self.assertRegex(next(iter(self.store.records)), rf"^{doc['id']}#2#")
        self.assertIn("$3.490", self.kn.search({"query": "despachamos costo", "minScore": 0})["results"][0]["text"])
        detail = self.kn.get_document(doc["id"])
        self.assertIsNotNone(next(v for v in detail["versions"] if v["version"] == 1).get("retiredAt"))
        self.assertEqual(self.fragments(doc)[0]["version"], 2)
        self.assertEqual(self.kn.list_fragments(doc["id"], None, "retired", "1")[0]["state"], "retired")

    def test_restore_brings_an_old_version_back(self):
        doc, _ = self.published()
        self.kn.new_version(doc["id"], {"text": DOC_TEXT.replace("$2.990", "$3.490")}, "t")
        self.process_all(doc)
        self.kn.approve_many({"documentId": doc["id"]})
        self.kn.publish(doc["id"])
        result = self.kn.restore(doc["id"], 1)
        self.assertEqual((result["published"], result["retired"]), (1, 1))
        self.assertIn("$2.990", self.kn.search({"query": "despachamos costo", "minScore": 0})["results"][0]["text"])
        self.assertEqual(result["document"]["publishedVersion"], 1)
        with self.assertRaises(service.ApiError):
            self.kn.restore(doc["id"], 7)

    def test_reprocess_drops_unpublished_fragments_and_reads_the_text_again(self):
        doc = self.text_document()
        self.process_all(doc)
        self.assertTrue(self.fragments(doc))
        result = self.kn.reprocess(doc["id"], "tester")["document"]
        self.assertEqual((result["status"], result["currentVersion"]), ("ready", 1))
        self.assertEqual(self.fragments(doc), [])

    def test_reprocess_is_refused_when_the_version_is_published(self):
        doc, _ = self.published()
        with self.assertRaises(service.ApiError) as raised:
            self.kn.reprocess(doc["id"], "tester")
        self.assertEqual(raised.exception.status, 409)
        self.assertEqual(len(self.store.records), 1)

    def test_unpublish_removes_vectors_and_returns_to_approved(self):
        doc, _ = self.published()
        self.assertEqual(self.kn.unpublish(doc["id"]), {"removed": 1})
        self.assertEqual(self.store.records, {})
        self.assertEqual(self.fragments(doc)[0]["state"], "approved")
        self.assertEqual(self.kn.publish(doc["id"])["published"], 1)

    def test_editing_a_published_fragment_pulls_it_out_of_the_store(self):
        doc, _ = self.published()
        fragment = self.fragments(doc)[0]
        edited = self.kn.edit_fragment(fragment["id"], {"text": fragment["text"] + " Y los sábados no."})
        self.assertNotEqual(edited["state"], "published")
        self.assertEqual(self.store.records, {})

    def test_disable_enable_retitle_and_delete_manage_the_vectors(self):
        doc, _ = self.published()
        self.kn.update_document(doc["id"], {"enabled": False})
        self.assertEqual(self.store.records, {})
        self.assertEqual(self.kn.search({"query": "despachamos", "minScore": 0})["results"], [])
        self.kn.update_document(doc["id"], {"enabled": True})
        self.assertEqual(len(self.store.records), 1)
        self.kn.update_document(doc["id"], {"title": "Otro título"})
        self.assertEqual(next(iter(self.store.records.values())).metadata["documentTitle"], "Otro título")
        self.kn.delete_document(doc["id"])
        self.assertEqual(self.store.records, {})

    def test_deleting_a_published_fragment_removes_its_vector(self):
        doc, _ = self.published()
        self.kn.delete_fragment(self.fragments(doc)[0]["id"])
        self.assertEqual(self.store.records, {})

    def test_publish_while_disabled_keeps_the_store_empty(self):
        doc = self.text_document()
        self.process_all(doc)
        self.kn.approve_many({"documentId": doc["id"]})
        self.kn.update_document(doc["id"], {"enabled": False})
        self.assertEqual(self.kn.publish(doc["id"])["published"], 1)
        self.assertEqual(self.store.records, {})

    def test_large_publish_is_batched(self):
        with mock.patch.object(service, "MAX_PUBLISH_PER_CALL", 1):
            text = "\n\n".join(f"Q: Pregunta {i}\nA: Respuesta número {i} con detalles" for i in range(3))
            doc = self.kn.create_document({"collectionId": self.collection["id"], "title": "FAQ", "kind": "faq", "text": text}, "t")["document"]
            self.process_all(doc)
            self.kn.approve_many({"documentId": doc["id"]})
            self.assertEqual(self.kn.publish(doc["id"])["remaining"], 2)
            self.assertEqual(self.kn.publish(doc["id"])["remaining"], 1)
            self.assertNotIn("remaining", self.kn.publish(doc["id"]))
            self.assertEqual(len(self.store.records), 3)


class SettingsStoreOverviewTest(Base):
    def test_settings_roundtrip_and_validation(self):
        self.assertEqual(self.kn.settings()["topK"], 5)
        saved = self.kn.save_settings({"topK": 3, "minScore": 0.4, "chunkTokens": 500, "citeSources": False})
        self.assertEqual((saved["topK"], saved["minScore"], saved["chunkTokens"], saved["citeSources"]), (3, 0.4, 500, False))
        self.assertEqual(self.kn.settings()["minScore"], 0.4)
        self.assertEqual(saved["embeddingModelId"], "amazon.titan-embed-text-v2:0")
        for bad in ({"topK": 0}, {"topK": True}, {"minScore": 1.5}, {"chunkTokens": 10}, {"citeSources": "si"}, {"structuringModelId": "us.anthropic.claude-opus-5-5"}):
            with self.assertRaises(service.ApiError, msg=str(bad)):
                self.kn.save_settings(bad)

    def test_chunk_setting_reaches_the_structuring_step(self):
        self.kn.save_settings({"chunkTokens": 250})
        seen = []
        real = structure.structure_section

        def spy(llm, source, section, title, reformat=False, chunk_tokens=0):
            seen.append(chunk_tokens)
            return real(llm, source, section, title, reformat, chunk_tokens)

        with mock.patch.object(structure, "structure_section", spy):
            self.process_all(self.text_document())
        self.assertEqual(seen, [250])

    def test_overview_counts(self):
        self.process_all(self.text_document())
        overview = self.kn.overview()
        self.assertEqual(overview["provider"], "s3vectors")
        self.assertEqual((overview["counts"]["collections"], overview["counts"]["documents"]), (1, 1))
        self.assertEqual(overview["counts"]["fragments"]["verified"], 1)
        self.assertTrue(overview["enabled"])

    def test_store_info_test_and_put(self):
        self.assertEqual(self.kn.store_info()["status"], "ok")
        result = self.kn.store_test()
        self.assertTrue(result["ok"])
        self.assertEqual([c["name"] for c in result["checks"]][:2], ["Conexión con el índice", "Modelo de embeddings"])
        self.assertEqual(self.store.records, {})
        with self.assertRaises(service.ApiError) as raised:
            self.kn.save_store({"host": "x"})
        self.assertEqual(raised.exception.status, 409)
        self.store.ping = mock.Mock(side_effect=RuntimeError("boom"))
        self.assertEqual(self.kn.store_info()["status"], "error")
        self.assertFalse(self.kn.store_test()["ok"])


class FakePgStore(FakeStore):
    def __init__(self, result):
        super().__init__()
        self.result, self.schema_calls = result, 0

    def test_connection(self):
        return self.result

    def ensure_schema(self):
        self.schema_calls += 1


class FakeSecrets:
    def __init__(self, current=None):
        self.value = json.dumps(current) if current else None
        self.puts = []

    def get_secret_value(self, SecretId):
        if self.value is None:
            raise KeyError("SecretString")
        return {"SecretString": self.value}

    def put_secret_value(self, SecretId, SecretString):
        self.puts.append((SecretId, SecretString))
        self.value = SecretString


PG_OK = {"ok": True, "code": "OK", "message": "x", "details": {"schemaReady": True}, "steps": [{"name": "connect", "ok": True}, {"name": "table", "ok": True}]}
PG_BODY = {"host": "db.example.com", "port": 5432, "database": "kb", "user": "app", "password": "s3cret-pass", "sslMode": "require"}


class PgvectorAdminTest(Base):
    def use_pg(self, result=PG_OK, secrets=None):
        self.pg = FakePgStore(result)
        self.secrets = secrets or FakeSecrets()
        self.resets = []
        self.deps.provider = "pgvector"
        self.deps.pg_secret_arn = "arn:aws:secretsmanager:us-east-1:1:secret:kb"
        self.deps.secrets_client = self.secrets
        self.deps.store = lambda: self.pg
        self.deps.reset_store = lambda: self.resets.append(1)

    def test_store_test_maps_the_diagnosis_to_spanish_checks(self):
        self.use_pg()
        result = self.kn.store_test()
        self.assertTrue(result["ok"])
        self.assertEqual([c["name"] for c in result["checks"]], ["Conexión", "Tabla de conocimiento"])

    def test_failed_diagnosis_gives_a_plain_message_and_no_technical_detail(self):
        self.use_pg({"ok": False, "code": "AUTH_FAILED", "message": "password authentication failed for user app", "details": {}, "steps": [{"name": "connect", "ok": False, "code": "AUTH_FAILED"}]})
        result = self.kn.store_test()
        self.assertFalse(result["ok"])
        self.assertEqual(result["detail"], "Usuario o contraseña incorrectos")
        self.assertNotIn("app", json.dumps(result["checks"]))

    def test_table_not_created_yet_is_ok_with_a_hint(self):
        self.use_pg({"ok": True, "code": "OK", "message": "x", "details": {"schemaReady": False}, "steps": [{"name": "connect", "ok": True}]})
        self.assertIn("se crea", self.kn.store_test()["detail"])

    def test_store_info_is_not_configured_without_a_valid_secret(self):
        self.use_pg()

        def broken():
            raise service.PgVectorError("CONFIG_INVALID", "missing host")

        self.deps.store = broken
        info = self.kn.store_info()
        self.assertEqual(info["status"], "not_configured")
        self.assertFalse(self.kn.store_test()["ok"])

    def test_save_store_writes_the_secret_resets_the_cache_and_creates_the_table(self):
        self.use_pg()
        self.pg.ping = lambda: True
        info = self.kn.save_store(PG_BODY)
        self.assertEqual(info["status"], "ok")
        saved = json.loads(self.secrets.puts[0][1])
        self.assertEqual((saved["host"], saved["password"], saved["sslMode"]), ("db.example.com", "s3cret-pass", "require"))
        self.assertEqual((len(self.resets), self.pg.schema_calls), (1, 1))
        self.assertNotIn("s3cret-pass", json.dumps(info))

    def test_save_store_keeps_the_saved_password_when_it_is_omitted(self):
        self.use_pg(secrets=FakeSecrets({**PG_BODY, "password": "old-pass"}))
        self.kn.save_store({k: v for k, v in PG_BODY.items() if k != "password"})
        self.assertEqual(json.loads(self.secrets.puts[0][1])["password"], "old-pass")

    def test_save_store_validates_and_requires_a_password_the_first_time(self):
        self.use_pg()
        for bad in ({**PG_BODY, "host": ""}, {**PG_BODY, "port": 0}, {**PG_BODY, "sslMode": "maybe"}, {**PG_BODY, "user": "a\nb"}, {k: v for k, v in PG_BODY.items() if k != "password"}):
            with self.assertRaises(service.ApiError, msg=str(bad)) as raised:
                self.kn.save_store(bad)
            self.assertEqual(raised.exception.status, 422)
        self.assertEqual(self.secrets.puts, [])

    def test_save_store_failure_does_not_echo_the_password(self):
        self.use_pg()
        self.secrets.put_secret_value = mock.Mock(side_effect=RuntimeError("denied s3cret-pass"))
        with self.assertRaises(service.ApiError) as raised:
            self.kn.save_store(PG_BODY)
        self.assertEqual(raised.exception.status, 502)
        self.assertNotIn("s3cret-pass", str(raised.exception))


def event(method, proxy, body=None, query=None, groups="developer", username="javier"):
    return {
        "httpMethod": method,
        "resource": "/admin/agent/knowledge/{proxy+}",
        "pathParameters": {"proxy": proxy},
        "queryStringParameters": query,
        "body": json.dumps(body) if body is not None else None,
        "requestContext": {"authorizer": {"groups": groups, "username": username}},
    }


class RoutesTest(Base):
    def setUp(self):
        super().setUp()
        index._state["kn"] = self.kn
        access.clear_cache()
        patcher = mock.patch.object(access, "_access_table", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def call(self, method, proxy, body=None, query=None, groups="developer"):
        response = index.handler(event(method, proxy, body, query, groups), None)
        return response["statusCode"], json.loads(response["body"])

    def test_the_whole_flow_through_the_handler(self):
        status, body = self.call("POST", "collections", {"name": "Prueba"})
        self.assertEqual((status, body["success"]), (200, True))
        collection = body["data"]
        _, body = self.call("POST", "documents", {"collectionId": collection["id"], "title": "Doc", "kind": "text", "text": DOC_TEXT})
        doc = body["data"]["document"]
        self.assertEqual(doc["status"], "ready")
        status, _ = self.call("POST", f"documents/{doc['id']}/process", {"sections": "all"})
        self.assertEqual(status, 202)
        self.run_queue()
        _, body = self.call("GET", f"documents/{doc['id']}/fragments", query={"state": "verified"})
        self.assertEqual(len(body["data"]), 1)
        fragment = body["data"][0]
        self.assertEqual(self.call("POST", f"fragments/{fragment['id']}/approve")[0], 200)
        self.assertEqual(self.call("POST", f"documents/{doc['id']}/publish")[1]["data"]["published"], 1)
        _, body = self.call("POST", "search", {"query": "despachamos lunes", "minScore": 0})
        self.assertEqual(body["data"]["results"][0]["fragmentId"], fragment["id"])
        self.assertEqual(self.call("GET", "overview")[1]["data"]["counts"]["fragments"]["published"], 1)
        self.assertEqual(self.call("DELETE", f"collections/{collection['id']}", query={"cascade": "true"})[0], 200)

    def test_errors_use_the_contract_envelope(self):
        status, body = self.call("GET", "documents/NOPE000000/outline")
        self.assertEqual((status, body["error"]["code"]), (404, "NOT_FOUND"))
        status, body = self.call("POST", "collections", {"name": ""})
        self.assertEqual((status, body["error"]["code"]), (422, "VALIDATION_ERROR"))
        self.assertEqual(self.call("GET", "nothing")[0], 404)
        response = index.handler({**event("POST", "collections"), "body": "{nope"}, None)
        self.assertEqual(response["statusCode"], 422)
        self.assertEqual(self.call("PUT", "store", {"host": "h"})[0], 409)

    def test_permissions_view_vs_manage(self):
        self.assertEqual(self.call("GET", "overview", groups="")[0], 403)
        self.assertEqual(self.call("POST", "collections", {"name": "x"}, groups="")[0], 403)
        viewer = {"menu": ["agent"], "actions": ["knowledge.view"]}
        with mock.patch.object(access, "permissions_for", return_value=viewer), mock.patch.object(access, "roles_of", return_value=["viewer"]):
            self.assertEqual(self.call("GET", "overview", groups="viewer")[0], 200)
            self.assertEqual(self.call("POST", "search", {"query": "x"}, groups="viewer")[0], 200)
            status, body = self.call("POST", "collections", {"name": "x"}, groups="viewer")
            self.assertEqual(status, 403)
            self.assertIn("cambiar", body["error"]["message"])
        no_page = {"menu": [], "actions": ["knowledge.view", "knowledge.manage"]}
        with mock.patch.object(access, "permissions_for", return_value=no_page), mock.patch.object(access, "roles_of", return_value=["x"]):
            self.assertEqual(self.call("GET", "overview", groups="x")[0], 403)

    def test_catalog_lists_the_new_actions(self):
        self.assertIn("knowledge.view", access.ACTIONS)
        self.assertIn("knowledge.manage", access.ACTIONS)

    def test_every_contract_route_is_matched(self):
        contract = [
            ("GET", "overview"), ("GET", "settings"), ("PUT", "settings"), ("GET", "collections"), ("POST", "collections"),
            ("PUT", "collections/ABC123"), ("DELETE", "collections/ABC123"), ("GET", "documents"), ("POST", "documents"),
            ("POST", "documents/ABC123/uploaded"), ("GET", "documents/ABC123"), ("PUT", "documents/ABC123"), ("DELETE", "documents/ABC123"),
            ("POST", "documents/ABC123/versions"), ("GET", "documents/ABC123/outline"), ("POST", "documents/ABC123/process"),
            ("POST", "documents/ABC123/sections/s0001/process"), ("GET", "documents/ABC123/fragments"), ("PUT", "fragments/ABC123_1_XYZ"),
            ("POST", "fragments/ABC123_1_XYZ/approve"), ("POST", "fragments/approve"), ("DELETE", "fragments/ABC123_1_XYZ"),
            ("POST", "fragments/ABC123_1_XYZ/split"), ("POST", "fragments/ABC123_1_XYZ/merge"), ("POST", "documents/ABC123/publish"),
            ("POST", "documents/ABC123/unpublish"), ("POST", "documents/ABC123/versions/2/restore"), ("POST", "search"),
            ("GET", "store"), ("POST", "store/test"), ("PUT", "store"),
        ]
        for method, path in contract:
            self.assertIsNotNone(service.match(method, path), f"{method} {path}")
        self.assertIsNone(service.match("DELETE", "overview"))


class WorkerTest(Base):
    def test_worker_ignores_garbage_and_unknown_messages(self):
        result = worker.handler({"Records": [{"body": "not json"}, {"body": json.dumps({"type": "other"})}, {}]}, None)
        self.assertEqual(result, {"ok": True})

    def test_worker_runs_section_messages_from_sqs_records(self):
        doc = self.text_document()
        self.kn.request_process(doc["id"], {"sections": "all"})
        worker.handler({"Records": [{"body": body} for body in self.queue.messages]}, None)
        self.assertEqual(self.kn.get_document(doc["id"])["sections"][0]["state"], "done")


if __name__ == "__main__":
    unittest.main()
