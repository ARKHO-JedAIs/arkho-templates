"""The knowledge base admin: collections, documents, sections, fragments, publishing and search.

Nothing here talks to AWS directly: the table, the bucket, the queue, the embedder, the vector store and
the models come in through ``Deps`` (see aws.py, store.py, embeddings.py, structure.py), so the whole
flow is tested with fakes. Handlers return plain data and raise ``ApiError``.

Keys in the single table (``pk``/``sk``):
    SETTINGS/SETTINGS            the settings        COLLECTIONS/<id>        a collection
    DOCUMENTS/<id>               a document          DOC#<id>/VER#<v>        a version (+ the ordinal counter)
    DOC#<id>/SEC#<v>#<i>         a section           DOC#<id>/FRG#<v>#<fragmentId>   a fragment
Originals live in the bucket under originals/<doc>/<v>/ and the extracted text under extracted/<doc>/<v>.txt.
A fragment id is <docId>_<version>_<random>, so its key is known from the id alone.
"""
import json
import os
import random
import re
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable

from . import extract as extractors
from . import outline as outlines
from . import structure, verify
from .pgvector_store import SSL_MODES, PgVectorError, load_config_from_secret
from .store import VectorRecord

STATES = ("draft", "verified", "review", "blocked", "approved", "published", "retired")
EDITABLE_STATES = ("draft", "verified", "review", "blocked")
MODES = ("literal", "reformat")
KINDS = ("file", "text", "faq")
MAX_TEXT_CHARS = 200_000
MAX_FRAGMENT_TEXT = 20_000
MAX_TITLE = 200
MAX_TAGS = 10
MAX_PUBLISH_PER_CALL = 300
EMBED_THREADS = 8
SEARCH_TOP_K_MAX = 20
CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
MIME_PATTERN = re.compile(r"^[\w.+-]+/[\w.+-]+$")
ID_PATTERN = re.compile(r"^[A-Z0-9]{10,40}$")


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code


def new_id() -> str:
    """26 characters, sortable by creation time (ULID-like)."""
    millis = int(time.time() * 1000)
    head = "".join(CROCKFORD[(millis >> shift) & 31] for shift in range(45, -5, -5))
    return head + "".join(random.choice(CROCKFORD) for _ in range(16))


def iso_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@dataclass
class Deps:
    repo: object
    blobs: object
    queue: object
    embedder: object
    store: Callable[[], object]
    llm: Callable[[str], object]
    vision: Callable | None = None
    provider: str = "s3vectors"
    structuring_model_id: str = ""
    embedding_model_id: str = ""
    defaults: dict = field(default_factory=lambda: {"topK": 5, "minScore": 0.3})
    # pgvector only: the Secrets Manager secret holding the connection, a boto3 client (None = default) and a cache reset
    pg_secret_arn: str = ""
    secrets_client: object | None = None
    reset_store: Callable[[], None] = lambda: None
    now: Callable[[], str] = iso_now
    new_id: Callable[[], str] = new_id


def _doc_pk(doc_id: str) -> str:
    return f"DOC#{doc_id}"


def _ver_sk(version: int) -> str:
    return f"VER#{version:04d}"


def _sec_sk(version: int, index: int) -> str:
    return f"SEC#{version:04d}#{index:04d}"


def _section_id(index: int) -> str:
    return f"s{index:04d}"


def _frag_sk(version: int, fragment_id: str) -> str:
    return f"FRG#{version:04d}#{fragment_id}"


def _clean_name(value: str) -> str:
    return re.sub(r"[^\w.\- ]", "_", value or "")[:100] or "archivo"


def _text_arg(body: dict, key: str, limit: int, required: bool = True) -> str:
    value = body.get(key)
    if value is None and not required:
        return ""
    if not isinstance(value, str) or (required and not value.strip()) or len(value) > limit:
        raise ApiError(422, "VALIDATION_ERROR", f"{key} debe ser un texto de hasta {limit} caracteres")
    return value.strip()


def _tags(body: dict) -> list[str]:
    value = body.get("tags", [])
    if not isinstance(value, list) or len(value) > MAX_TAGS or not all(isinstance(t, str) and 0 < len(t.strip()) <= 40 for t in value):
        raise ApiError(422, "VALIDATION_ERROR", f"tags debe ser una lista de hasta {MAX_TAGS} textos cortos")
    return [t.strip() for t in value]


class Knowledge:
    def __init__(self, deps: Deps):
        self.d = deps
        self.repo = deps.repo
        self.blobs = deps.blobs

    # ---------------------------------------------------------------- settings

    def settings(self) -> dict:
        saved = self.repo.get("SETTINGS", "SETTINGS") or {}
        return {
            "topK": int(saved.get("topK", self.d.defaults.get("topK", 5))),
            "minScore": float(saved.get("minScore", self.d.defaults.get("minScore", 0.3))),
            "chunkTokens": int(saved.get("chunkTokens", outlines.DEFAULT_CHUNK_TOKENS)),
            "citeSources": bool(saved.get("citeSources", True)),
            "structuringModelId": self.d.structuring_model_id,
            "embeddingModelId": self.d.embedding_model_id,
        }

    def save_settings(self, body: dict) -> dict:
        current = self.settings()
        top_k = body.get("topK", current["topK"])
        min_score = body.get("minScore", current["minScore"])
        chunk = body.get("chunkTokens", current["chunkTokens"])
        cite = body.get("citeSources", current["citeSources"])
        model = body.get("structuringModelId", current["structuringModelId"])
        if not isinstance(top_k, int) or isinstance(top_k, bool) or not 1 <= top_k <= SEARCH_TOP_K_MAX:
            raise ApiError(422, "VALIDATION_ERROR", f"topK debe ser un entero de 1 a {SEARCH_TOP_K_MAX}")
        if not isinstance(min_score, (int, float)) or isinstance(min_score, bool) or not 0 <= min_score <= 1:
            raise ApiError(422, "VALIDATION_ERROR", "minScore debe ser un número de 0 a 1")
        if not isinstance(chunk, int) or isinstance(chunk, bool) or not 200 <= chunk <= 1200:
            raise ApiError(422, "VALIDATION_ERROR", "chunkTokens debe ser un entero de 200 a 1200")
        if not isinstance(cite, bool):
            raise ApiError(422, "VALIDATION_ERROR", "citeSources debe ser verdadero o falso")
        if model != current["structuringModelId"]:
            raise ApiError(422, "VALIDATION_ERROR", "El modelo de estructuración solo cambia con un nuevo despliegue (RAG_STRUCTURING_MODEL_ID)")
        self.repo.put({"pk": "SETTINGS", "sk": "SETTINGS", "topK": top_k, "minScore": str(min_score), "chunkTokens": chunk, "citeSources": cite})
        return self.settings()

    # ------------------------------------------------------------ collections

    def _collection(self, collection_id: str) -> dict:
        item = self.repo.get("COLLECTIONS", collection_id)
        if not item:
            raise ApiError(404, "NOT_FOUND", "La colección no existe")
        return item

    def _collection_public(self, item: dict, count: int) -> dict:
        return {
            "id": item["id"],
            "name": item["name"],
            "description": item.get("description", ""),
            "instructions": item.get("instructions", ""),
            "createdAt": item["createdAt"],
            "documentCount": count,
        }

    def list_collections(self) -> list[dict]:
        counts: dict[str, int] = {}
        for doc in self.repo.query("DOCUMENTS"):
            counts[doc["collectionId"]] = counts.get(doc["collectionId"], 0) + 1
        items = sorted(self.repo.query("COLLECTIONS"), key=lambda i: i["createdAt"])
        return [self._collection_public(item, counts.get(item["id"], 0)) for item in items]

    def create_collection(self, body: dict) -> dict:
        item = {
            "pk": "COLLECTIONS",
            "sk": self.d.new_id(),
            "name": _text_arg(body, "name", 80),
            "description": _text_arg(body, "description", 400, required=False),
            "instructions": _text_arg(body, "instructions", 1000, required=False),
            "createdAt": self.d.now(),
        }
        item["id"] = item["sk"]
        self.repo.put(item)
        return self._collection_public(item, 0)

    def update_collection(self, collection_id: str, body: dict) -> dict:
        item = self._collection(collection_id)
        for key, limit in (("name", 80), ("description", 400), ("instructions", 1000)):
            if key in body:
                item[key] = _text_arg(body, key, limit, required=key == "name")
        self.repo.put(item)
        return self._collection_public(item, sum(1 for d in self.repo.query("DOCUMENTS") if d["collectionId"] == collection_id))

    def delete_collection(self, collection_id: str, cascade: bool) -> dict:
        self._collection(collection_id)
        docs = [d for d in self.repo.query("DOCUMENTS") if d["collectionId"] == collection_id]
        if docs and not cascade:
            raise ApiError(409, "CONFLICT", f"La colección tiene {len(docs)} documentos; bórralos o usa cascade=true")
        for doc in docs:
            self.delete_document(doc["id"])
        self.repo.delete("COLLECTIONS", collection_id)
        return {"deleted": True, "documents": len(docs)}

    # -------------------------------------------------------------- documents

    def _doc(self, doc_id: str) -> dict:
        if not ID_PATTERN.match(doc_id or ""):
            raise ApiError(404, "NOT_FOUND", "El documento no existe")
        item = self.repo.get("DOCUMENTS", doc_id)
        if not item:
            raise ApiError(404, "NOT_FOUND", "El documento no existe")
        return item

    def _public(self, doc: dict) -> dict:
        counts = {state: int((doc.get("counts") or {}).get(state, 0)) for state in STATES}
        out = {
            "id": doc["id"],
            "collectionId": doc["collectionId"],
            "title": doc["title"],
            "kind": doc["kind"],
            "tags": doc.get("tags", []),
            "mode": doc.get("mode", "literal"),
            "enabled": bool(doc.get("enabled", True)),
            "status": doc["status"],
            "currentVersion": int(doc["currentVersion"]),
            "sectionCount": int(doc.get("sectionCount", 0)),
            "counts": counts,
            "createdAt": doc["createdAt"],
            "updatedAt": doc["updatedAt"],
            "publishedVersion": doc.get("publishedVersion"),
            "extraction": doc.get("extraction"),
        }
        for key in ("error", "fileName", "mimeType", "size"):
            if doc.get(key) not in (None, ""):
                out[key] = doc[key]
        return out

    def _save_doc(self, doc: dict) -> dict:
        doc["updatedAt"] = self.d.now()
        self.repo.put(doc)
        return doc

    def list_documents(self, collection: str | None) -> list[dict]:
        docs = [d for d in self.repo.query("DOCUMENTS") if not collection or d["collectionId"] == collection]
        return [self._public(d) for d in sorted(docs, key=lambda d: d["createdAt"], reverse=True)]

    def _version(self, doc_id: str, version: int) -> dict:
        item = self.repo.get(_doc_pk(doc_id), _ver_sk(version))
        if not item:
            raise ApiError(404, "NOT_FOUND", "La versión no existe")
        return item

    def _validate_file(self, body: dict) -> tuple[str, str, int]:
        name = _text_arg(body, "fileName", 240)
        mime = _text_arg(body, "mimeType", 120)
        size = body.get("size")
        if not isinstance(size, int) or isinstance(size, bool) or size <= 0:
            raise ApiError(422, "VALIDATION_ERROR", "size debe ser el tamaño del archivo en bytes")
        extension = extractors.extension_of(name)
        if extension not in extractors.SUPPORTED_EXTENSIONS:
            raise ApiError(422, "VALIDATION_ERROR", f"No se pueden leer archivos .{extension or 'sin extensión'}")
        if size > extractors.MAX_FILE_BYTES:
            raise ApiError(422, "VALIDATION_ERROR", "El archivo supera el máximo de 20 MB")
        if not MIME_PATTERN.match(mime):
            raise ApiError(422, "VALIDATION_ERROR", "mimeType no es válido")
        return name, mime, size

    def _new_version(self, doc: dict, name: str, mime: str, size: int, actor: str, number: int, kind: str) -> dict:
        key = f"originals/{doc['id']}/{number}/{_clean_name(name)}"
        version = {
            "pk": _doc_pk(doc["id"]),
            "sk": _ver_sk(number),
            "version": number,
            "fileName": name,
            "mimeType": mime,
            "size": size,
            "s3Key": key,
            "createdAt": self.d.now(),
            "createdBy": actor,
            "kind": kind,
            "nextOrdinal": 0,
        }
        self.repo.put(version)
        return version

    def _upload(self, version: dict) -> dict:
        return {
            "url": self.blobs.presign_put(version["s3Key"], version["mimeType"], int(version["size"])),
            "method": "PUT",
            "headers": {"Content-Type": version["mimeType"]},
        }

    def create_document(self, body: dict, actor: str) -> dict:
        collection = self._collection(_text_arg(body, "collectionId", 40))
        kind = body.get("kind")
        if kind not in KINDS:
            raise ApiError(422, "VALIDATION_ERROR", "kind debe ser file, text o faq")
        mode = body.get("mode", "literal")
        if mode not in MODES:
            raise ApiError(422, "VALIDATION_ERROR", "mode debe ser literal o reformat")
        now = self.d.now()
        doc = {
            "pk": "DOCUMENTS",
            "sk": self.d.new_id(),
            "collectionId": collection["id"],
            "title": _text_arg(body, "title", MAX_TITLE),
            "kind": kind,
            "tags": _tags(body),
            "mode": mode,
            "enabled": True,
            "status": "uploaded",
            "currentVersion": 1,
            "sectionCount": 0,
            "counts": {state: 0 for state in STATES},
            "createdAt": now,
            "updatedAt": now,
        }
        doc["id"] = doc["sk"]
        if kind == "file":
            name, mime, size = self._validate_file(body)
            doc.update(fileName=name, mimeType=mime, size=size)
            version = self._new_version(doc, name, mime, size, actor, 1, "file")
            self.repo.put(doc)
            return {"document": self._public(doc), "upload": self._upload(version)}
        text = self._text_body(body)
        name = "preguntas.txt" if kind == "faq" else "texto.txt"
        doc.update(fileName=name, mimeType="text/plain", size=len(text.encode("utf-8")))
        version = self._new_version(doc, name, "text/plain", doc["size"], actor, 1, kind)
        self.repo.put(doc)
        self.blobs.put_text(version["s3Key"], text)
        self.run_extraction(doc["id"], 1)
        return {"document": self._public(self._doc(doc["id"]))}

    def _text_body(self, body: dict) -> str:
        text = body.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ApiError(422, "VALIDATION_ERROR", "Escribe el texto del documento")
        if len(text) > MAX_TEXT_CHARS:
            raise ApiError(422, "VALIDATION_ERROR", f"El texto supera {MAX_TEXT_CHARS} caracteres; sube un archivo")
        return text

    def file_uploaded(self, doc_id: str) -> dict:
        doc = self._doc(doc_id)
        version = self._version(doc_id, int(doc["currentVersion"]))
        if version.get("kind") != "file":
            raise ApiError(409, "CONFLICT", "Este documento no espera un archivo")
        size = self.blobs.size(version["s3Key"])
        if size is None:
            raise ApiError(409, "CONFLICT", "El archivo todavía no llegó; sube el archivo y vuelve a intentar")
        if size > extractors.MAX_FILE_BYTES:
            self.blobs.delete(version["s3Key"])
            raise ApiError(422, "VALIDATION_ERROR", "El archivo supera el máximo de 20 MB")
        doc["status"] = "extracting"
        doc.pop("error", None)
        self._save_doc(doc)
        self.d.queue.send(json.dumps({"type": "extract", "documentId": doc_id, "version": int(doc["currentVersion"])}))
        return self._public(doc)

    def get_document(self, doc_id: str) -> dict:
        doc = self._doc(doc_id)
        versions = [
            {k: v for k, v in {"version": int(i["version"]), "fileName": i["fileName"], "size": int(i["size"]), "createdAt": i["createdAt"], "createdBy": i.get("createdBy", ""), "retiredAt": i.get("retiredAt")}.items() if v is not None}
            for i in self.repo.query(_doc_pk(doc_id), "VER#")
        ]
        return {"document": self._public(doc), "versions": versions, "sections": [self._section_public(s) for s in self._sections(doc_id, int(doc["currentVersion"]))]}

    def update_document(self, doc_id: str, body: dict) -> dict:
        doc = self._doc(doc_id)
        reindex = False
        was_enabled = bool(doc.get("enabled", True))
        if "title" in body:
            if _text_arg(body, "title", MAX_TITLE) != doc["title"]:
                reindex = True
            doc["title"] = _text_arg(body, "title", MAX_TITLE)
        if "tags" in body:
            doc["tags"] = _tags(body)
        if "mode" in body:
            if body["mode"] not in MODES:
                raise ApiError(422, "VALIDATION_ERROR", "mode debe ser literal o reformat")
            doc["mode"] = body["mode"]
        if "collectionId" in body:
            collection = self._collection(_text_arg(body, "collectionId", 40))
            reindex = reindex or collection["id"] != doc["collectionId"]
            doc["collectionId"] = collection["id"]
        if "enabled" in body:
            if not isinstance(body["enabled"], bool):
                raise ApiError(422, "VALIDATION_ERROR", "enabled debe ser verdadero o falso")
            doc["enabled"] = body["enabled"]
        self._save_doc(doc)
        enabled = bool(doc["enabled"])
        if was_enabled and not enabled:
            self._unindex(self._fragments(doc_id, states=("published",)))
        elif enabled and (reindex or not was_enabled):
            published = self._fragments(doc_id, states=("published",))
            if published:
                self._index(doc, published)
        return self._public(doc)

    def delete_document(self, doc_id: str) -> dict:
        doc = self._doc(doc_id)
        fragments = self._fragments(doc_id)
        self._unindex([f for f in fragments if f.get("vectorKey")])
        for item in self.repo.query(_doc_pk(doc_id)):
            self.repo.delete(item["pk"], item["sk"])
        self.blobs.delete_prefix(f"originals/{doc_id}/")
        self.blobs.delete_prefix(f"extracted/{doc_id}/")
        self.repo.delete("DOCUMENTS", doc["id"])
        return {"deleted": True, "fragments": len(fragments)}

    def new_version(self, doc_id: str, body: dict, actor: str) -> dict:
        doc = self._doc(doc_id)
        number = int(doc["currentVersion"]) + 1
        if doc["kind"] == "file":
            name, mime, size = self._validate_file(body)
            version = self._new_version(doc, name, mime, size, actor, number, "file")
            upload = self._upload(version)
        else:
            text = self._text_body(body)
            name = "preguntas.txt" if doc["kind"] == "faq" else "texto.txt"
            version = self._new_version(doc, name, "text/plain", len(text.encode("utf-8")), actor, number, doc["kind"])
            self.blobs.put_text(version["s3Key"], text)
            upload = None
        doc.update(currentVersion=number, status="uploaded", sectionCount=0, fileName=version["fileName"], mimeType=version["mimeType"], size=version["size"])
        doc.pop("error", None)
        self._save_doc(doc)
        if upload is None:
            self.run_extraction(doc_id, number)
            return {"document": self._public(self._doc(doc_id))}
        return {"document": self._public(doc), "upload": upload}

    def reprocess(self, doc_id: str, actor: str) -> dict:
        """Reads the current version again and drops its unpublished fragments; published ones stay untouched."""
        doc = self._doc(doc_id)
        number = int(doc["currentVersion"])
        if number < 1 or doc.get("status") == "extracting":
            raise ApiError(409, "CONFLICT", "El documento todavía no se puede volver a procesar")
        if self._fragments(doc_id, number, states=("published",)):
            raise ApiError(409, "CONFLICT", "Esta versión ya está publicada. Despublícala o sube una versión nueva.")
        for fragment in self._fragments(doc_id, number):
            self._drop_vector(fragment)
            self.repo.delete(fragment["pk"], fragment["sk"])
        self.run_extraction(doc_id, number)
        self.recount(doc_id)
        return {"document": self._public(self._doc(doc_id))}

    # ------------------------------------------------------------ extraction

    def _extracted_key(self, doc_id: str, version: int) -> str:
        return f"extracted/{doc_id}/{version}.txt"

    def _records_key(self, doc_id: str, version: int) -> str:
        return f"extracted/{doc_id}/{version}.records.json"

    def run_extraction(self, doc_id: str, version_number: int) -> None:
        """Reads the stored original, saves the text and the outline, and leaves the document ready or in error."""
        doc = self._doc(doc_id)
        version = self._version(doc_id, version_number)
        try:
            data = self.blobs.get_bytes(version["s3Key"])
            if version.get("kind") == "faq":
                extracted = extractors.parse_faq(extractors.decode(data))
            elif version.get("kind") == "text":
                extracted = extractors.Extracted(text=extractors.check_size(extractors.clean_text(extractors.decode(data))))
            else:
                extracted = extractors.extract(data, version["fileName"], self.d.vision)
            sections = outlines.build_sections(extracted, doc["title"])
        except (extractors.ExtractError, outlines.OutlineError) as error:
            return self._extraction_failed(doc_id, version_number, str(error))
        except Exception as error:  # noqa: BLE001
            self._log_error("extraction failed", error)
            return self._extraction_failed(doc_id, version_number, "No se pudo leer el archivo. Inténtalo de nuevo o sube otro formato.")
        self.blobs.put_text(self._extracted_key(doc_id, version_number), extracted.text)
        if extracted.records:
            self.blobs.put_text(self._records_key(doc_id, version_number), json.dumps(extracted.records))
        for old in self.repo.query(_doc_pk(doc_id), f"SEC#{version_number:04d}#"):
            self.repo.delete(old["pk"], old["sk"])
        for section in sections:
            chars = section["end"] - section["start"]
            self.repo.put(
                {
                    "pk": _doc_pk(doc_id),
                    "sk": _sec_sk(version_number, section["index"]),
                    "id": _section_id(section["index"]),
                    "documentId": doc_id,
                    "version": version_number,
                    "index": section["index"],
                    "title": section["title"],
                    "level": section["level"],
                    "start": section["start"],
                    "end": section["end"],
                    "chars": chars,
                    "estimatedTokens": outlines.tokens_of(chars),
                    "state": "pending",
                }
            )
        version.update(contentKind=extracted.kind, extraction=extracted.method, chars=len(extracted.text))
        self.repo.put(version)
        doc = self._doc(doc_id)
        doc.update(status="ready", sectionCount=len(sections), extraction=extracted.method)
        doc.pop("error", None)
        self._save_doc(doc)

    def _extraction_failed(self, doc_id: str, version_number: int, message: str) -> None:
        doc = self._doc(doc_id)
        if int(doc["currentVersion"]) == version_number:
            doc.update(status="error", error=message)
            self._save_doc(doc)

    def _log_error(self, what: str, error: Exception) -> None:
        from common import get_logger

        get_logger(__name__).exception("Knowledge: %s", what, exc_info=error)

    # -------------------------------------------------------------- outline

    def _sections(self, doc_id: str, version: int) -> list[dict]:
        return sorted(self.repo.query(_doc_pk(doc_id), f"SEC#{version:04d}#"), key=lambda s: s["index"])

    def _section_public(self, section: dict) -> dict:
        out = {k: section[k] for k in ("id", "documentId", "index", "title", "level", "chars", "estimatedTokens", "state")}
        if section.get("error"):
            out["error"] = section["error"]
        return out

    def _content_kind(self, doc_id: str, version: int) -> str:
        return self._version(doc_id, version).get("contentKind", "prose")

    def _estimate(self, doc_id: str, version: int, sections: list[dict], mode: str) -> dict:
        if self._content_kind(doc_id, version) != "prose":
            return outlines.estimate_cost(0, 0)
        return outlines.estimate_sections([s["chars"] for s in sections], reformat=mode == "reformat")

    def outline(self, doc_id: str) -> dict:
        doc = self._doc(doc_id)
        version = int(doc["currentVersion"])
        if doc["status"] != "ready":
            raise ApiError(409, "CONFLICT", "El documento todavía no está listo")
        sections = self._sections(doc_id, version)
        pending = [s for s in sections if s["state"] in ("pending", "error")]
        return {"sections": [self._section_public(s) for s in sections], "estimate": self._estimate(doc_id, version, pending, doc["mode"])}

    def request_process(self, doc_id: str, body: dict) -> dict:
        doc = self._doc(doc_id)
        if doc["status"] != "ready":
            raise ApiError(409, "CONFLICT", "El documento todavía no está listo")
        mode = body.get("mode") or doc["mode"]
        if mode not in MODES:
            raise ApiError(422, "VALIDATION_ERROR", "mode debe ser literal o reformat")
        version = int(doc["currentVersion"])
        sections = self._sections(doc_id, version)
        spec = body.get("sections", "all")
        if isinstance(spec, list):
            by_id = {s["id"]: s for s in sections}
            if not spec or not all(isinstance(i, str) and i in by_id for i in spec):
                raise ApiError(404, "NOT_FOUND", "Alguna sección no existe")
            chosen = [by_id[i] for i in dict.fromkeys(spec)]
        else:
            eligible = [s for s in sections if s["state"] in ("pending", "error")]
            if spec == "all":
                chosen = eligible
            elif isinstance(spec, str) and re.fullmatch(r"next:[1-9]\d{0,2}", spec):
                chosen = eligible[: int(spec.split(":")[1])]
            else:
                raise ApiError(422, "VALIDATION_ERROR", 'sections debe ser una lista de ids, "all" o "next:N"')
        return self._queue_sections(doc, version, chosen, mode)

    def request_process_section(self, doc_id: str, section_id: str, body: dict | None = None) -> dict:
        return self.request_process(doc_id, {"sections": [section_id], **(body or {})})

    def _queue_sections(self, doc: dict, version: int, chosen: list[dict], mode: str) -> dict:
        queued = []
        for section in chosen:
            if section["state"] == "processing":
                continue
            kept = [f for f in self._fragments(doc["id"], section_id=section["id"], version=version) if f["state"] in ("approved", "published")]
            if kept:
                raise ApiError(409, "CONFLICT", f"La sección «{section['title']}» ya tiene fragmentos aprobados; bórralos para volver a procesarla")
            queued.append(section)
        for section in queued:
            section.update(state="processing")
            section.pop("error", None)
            self.repo.put(section)
            try:
                self.d.queue.send(json.dumps({"type": "section", "documentId": doc["id"], "version": version, "sectionId": section["id"], "mode": mode}))
            except Exception:  # noqa: BLE001
                section.update(state="error", error="No se pudo encolar la sección. Inténtalo de nuevo.")
                self.repo.put(section)
                raise ApiError(502, "QUEUE_ERROR", "No se pudo encolar el trabajo")
        return {"queued": len(queued), "estimate": self._estimate(doc["id"], version, queued, mode)}

    # --------------------------------------------------------------- worker

    def process_section(self, doc_id: str, version: int, section_id: str, mode: str) -> None:
        """Structures one section into draft fragments; the section ends ``done`` or ``error``."""
        index = int(section_id[1:])
        section = self.repo.get(_doc_pk(doc_id), _sec_sk(version, index))
        doc = self.repo.get("DOCUMENTS", doc_id)
        if not section or not doc:
            return
        try:
            source = self.blobs.get_text(self._extracted_key(doc_id, version))
            settings = self.settings()
            kind = self._content_kind(doc_id, version)
            if kind in ("rows", "faq"):
                records = json.loads(self.blobs.get_text(self._records_key(doc_id, version)))
                mine = [r for r in records if section["start"] <= r["start"] and r["end"] <= section["end"]]
                drafts = structure.record_fragments(source, mine, kind)
            else:
                drafts = structure.structure_section(
                    self.d.llm(self.d.structuring_model_id),
                    source,
                    section,
                    doc["title"],
                    reformat=mode == "reformat",
                    chunk_tokens=settings["chunkTokens"],
                )
            self._save_drafts(doc, version, section, drafts)
        except structure.StructureError as error:
            self._section_error(section, f"El modelo no pudo estructurar la sección: {error}")
        except Exception as error:  # noqa: BLE001
            self._log_error("section processing failed", error)
            self._section_error(section, "No se pudo procesar la sección. Inténtalo de nuevo.")
        self.recount(doc_id)

    def _section_error(self, section: dict, message: str) -> None:
        section.update(state="error", error=message)
        self.repo.put(section)

    def _save_drafts(self, doc: dict, version: int, section: dict, drafts: list[dict]) -> None:
        doc_id = doc["id"]
        existing = self._fragments(doc_id, version=version)
        for old in existing:
            if old["sectionId"] == section["id"] and old["state"] in EDITABLE_STATES:
                self.repo.delete(old["pk"], old["sk"])
        texts = [f["text"] for f in existing if f["sectionId"] != section["id"] and f["state"] != "retired"]
        last = self.repo.increment(_doc_pk(doc_id), _ver_sk(version), "nextOrdinal", len(drafts))
        first = last - len(drafts) + 1
        for number, draft in enumerate(drafts):
            checks, state = verify.verify(draft["text"], draft["sourceText"], strict=draft["rewritten"], others=texts)
            texts.append(draft["text"])
            fragment_id = f"{doc_id}_{version}_{self.d.new_id()[10:18]}"
            self.repo.put(
                {
                    "pk": _doc_pk(doc_id),
                    "sk": _frag_sk(version, fragment_id),
                    "id": fragment_id,
                    "documentId": doc_id,
                    "sectionId": section["id"],
                    "version": version,
                    "ordinal": first + number,
                    "text": draft["text"],
                    "sourceText": draft["sourceText"],
                    "sourceSpan": draft["sourceSpan"],
                    "state": state,
                    "checks": checks,
                    "aids": draft["aids"],
                    "edited": False,
                    "rewritten": draft["rewritten"],
                    "updatedAt": self.d.now(),
                }
            )
        section.update(state="done")
        section.pop("error", None)
        self.repo.put(section)

    # -------------------------------------------------------------- fragments

    def _fragments(self, doc_id: str, version: int | None = None, section_id: str | None = None, states: tuple | None = None) -> list[dict]:
        prefix = f"FRG#{version:04d}#" if version else "FRG#"
        items = self.repo.query(_doc_pk(doc_id), prefix)
        if section_id:
            items = [i for i in items if i["sectionId"] == section_id]
        if states:
            items = [i for i in items if i["state"] in states]
        return sorted(items, key=lambda i: (i["version"], int(i["sectionId"][1:]), (i.get("sourceSpan") or {}).get("start", 0), i["ordinal"]))

    def _fragment_public(self, item: dict) -> dict:
        return {
            "id": item["id"],
            "documentId": item["documentId"],
            "sectionId": item["sectionId"],
            "version": int(item["version"]),
            "text": item["text"],
            "sourceText": item["sourceText"],
            "sourceSpan": item.get("sourceSpan"),
            "state": item["state"],
            "checks": item.get("checks", []),
            "aids": item.get("aids", {}),
            "edited": bool(item.get("edited", False)),
            "updatedAt": item["updatedAt"],
        }

    def _fragment(self, fragment_id: str) -> dict:
        parts = (fragment_id or "").split("_")
        if len(parts) != 3 or not ID_PATTERN.match(parts[0]) or not parts[1].isdigit():
            raise ApiError(404, "NOT_FOUND", "El fragmento no existe")
        item = self.repo.get(_doc_pk(parts[0]), _frag_sk(int(parts[1]), fragment_id))
        if not item:
            raise ApiError(404, "NOT_FOUND", "El fragmento no existe")
        return item

    def list_fragments(self, doc_id: str, section: str | None, state: str | None, version: str | None) -> list[dict]:
        doc = self._doc(doc_id)
        if state and state not in STATES:
            raise ApiError(422, "VALIDATION_ERROR", "state no es válido")
        number = int(version) if version and version.isdigit() else int(doc["currentVersion"])
        return [self._fragment_public(f) for f in self._fragments(doc_id, version=number, section_id=section or None, states=(state,) if state else None)]

    def _reverify(self, fragment: dict) -> None:
        others = [f["text"] for f in self._fragments(fragment["documentId"], version=int(fragment["version"])) if f["id"] != fragment["id"] and f["state"] != "retired"]
        checks, state = verify.verify(fragment["text"], fragment["sourceText"], strict=bool(fragment.get("rewritten")), others=others)
        fragment.update(checks=checks, state=state, updatedAt=self.d.now())

    def _drop_vector(self, fragment: dict) -> None:
        if fragment.get("vectorKey"):
            self.d.store().delete([fragment["vectorKey"]])
            fragment.pop("vectorKey", None)
            fragment.pop("publishedAt", None)

    def edit_fragment(self, fragment_id: str, body: dict) -> dict:
        fragment = self._fragment(fragment_id)
        text = body.get("text")
        if not isinstance(text, str) or len(text) > MAX_FRAGMENT_TEXT:
            raise ApiError(422, "VALIDATION_ERROR", f"text debe ser un texto de hasta {MAX_FRAGMENT_TEXT} caracteres")
        if fragment["state"] == "retired":
            raise ApiError(409, "CONFLICT", "Este fragmento es de una versión retirada")
        self._drop_vector(fragment)
        fragment["text"] = text.strip()
        if isinstance(body.get("aids"), dict):
            fragment["aids"] = structure._clean_aids(body["aids"], fragment.get("aids", {}).get("title", ""))
        fragment["edited"] = True
        self._reverify(fragment)
        self.repo.put(fragment)
        self.recount(fragment["documentId"])
        return self._fragment_public(fragment)

    def _approve(self, fragment: dict) -> bool:
        if fragment["state"] == "draft":
            self._reverify(fragment)
        if fragment["state"] in ("verified", "review"):
            fragment.update(state="approved", updatedAt=self.d.now())
            self.repo.put(fragment)
            return True
        return False

    def approve_fragment(self, fragment_id: str) -> dict:
        fragment = self._fragment(fragment_id)
        if fragment["state"] == "blocked":
            raise ApiError(409, "FRAGMENT_BLOCKED", "Este fragmento dice algo que no está en el original; edítalo antes de aprobarlo")
        if fragment["state"] in ("approved", "published"):
            return self._fragment_public(fragment)
        if fragment["state"] == "retired":
            raise ApiError(409, "CONFLICT", "Este fragmento es de una versión retirada")
        self._approve(fragment)
        self.recount(fragment["documentId"])
        return self._fragment_public(fragment)

    def approve_many(self, body: dict) -> dict:
        ids = body.get("ids")
        approved = skipped = 0
        docs: set[str] = set()
        if ids is not None:
            if not isinstance(ids, list) or not ids or len(ids) > 500 or not all(isinstance(i, str) for i in ids):
                raise ApiError(422, "VALIDATION_ERROR", "ids debe ser una lista de hasta 500 ids")
            fragments = [self._fragment(i) for i in ids]
            only_verified = False
        else:
            doc_id = body.get("documentId")
            if not isinstance(doc_id, str):
                raise ApiError(422, "VALIDATION_ERROR", "Indica ids, o documentId con sectionId opcional")
            doc = self._doc(doc_id)
            section = body.get("sectionId") if isinstance(body.get("sectionId"), str) else None
            fragments = self._fragments(doc_id, version=int(doc["currentVersion"]), section_id=section)
            only_verified = True
        for fragment in fragments:
            if only_verified and fragment["state"] != "verified":
                skipped += 1
            elif fragment["state"] in ("blocked", "retired", "approved", "published"):
                skipped += 1
            elif self._approve(fragment):
                approved += 1
                docs.add(fragment["documentId"])
            else:
                skipped += 1
        for doc_id in docs:
            self.recount(doc_id)
        return {"approved": approved, "skipped": skipped}

    def delete_fragment(self, fragment_id: str) -> dict:
        fragment = self._fragment(fragment_id)
        self._drop_vector(fragment)
        self.repo.delete(fragment["pk"], fragment["sk"])
        self.recount(fragment["documentId"])
        return {"deleted": True}

    def _new_fragment_from(self, base: dict, **changes) -> dict:
        last = self.repo.increment(_doc_pk(base["documentId"]), _ver_sk(int(base["version"])), "nextOrdinal", 1)
        fragment_id = f"{base['documentId']}_{base['version']}_{self.d.new_id()[10:18]}"
        item = {k: v for k, v in base.items() if k not in ("vectorKey", "publishedAt")}
        item.update(id=fragment_id, sk=_frag_sk(int(base["version"]), fragment_id), ordinal=last, edited=True, **changes)
        return item

    def split_fragment(self, fragment_id: str, body: dict) -> dict:
        fragment = self._fragment(fragment_id)
        at = body.get("at")
        text = fragment["text"]
        if not isinstance(at, int) or isinstance(at, bool) or not 0 < at < len(text) or not text[:at].strip() or not text[at:].strip():
            raise ApiError(422, "VALIDATION_ERROR", "at debe caer dentro del texto, con texto a cada lado")
        if fragment["state"] == "retired":
            raise ApiError(409, "CONFLICT", "Este fragmento es de una versión retirada")
        self._drop_vector(fragment)
        literal = text == fragment["sourceText"] and fragment.get("sourceSpan")
        first, second = text[:at], text[at:]
        span = fragment.get("sourceSpan")
        second_changes = {"text": second.strip(), "aids": {**fragment.get("aids", {}), "title": (fragment.get("aids", {}).get("title", "") + " (2)")[:structure.MAX_TITLE]}}
        if literal:
            cut = span["start"] + at
            fragment.update(sourceText=first, sourceSpan={"start": span["start"], "end": cut})
            second_changes.update(sourceText=second, sourceSpan={"start": cut, "end": span["end"]})
        fragment["text"] = first.strip()
        fragment["edited"] = True
        other = self._new_fragment_from(fragment, **second_changes)
        for item in (fragment, other):
            self._reverify(item)
            self.repo.put(item)
        self.recount(fragment["documentId"])
        return {"fragments": [self._fragment_public(fragment), self._fragment_public(other)]}

    def merge_fragment(self, fragment_id: str) -> dict:
        fragment = self._fragment(fragment_id)
        ordered = self._fragments(fragment["documentId"], version=int(fragment["version"]), section_id=fragment["sectionId"])
        position = next(i for i, f in enumerate(ordered) if f["id"] == fragment_id)
        if position + 1 >= len(ordered):
            raise ApiError(409, "CONFLICT", "No hay un fragmento siguiente en esta sección")
        following = ordered[position + 1]
        if "retired" in (fragment["state"], following["state"]):
            raise ApiError(409, "CONFLICT", "Este fragmento es de una versión retirada")
        self._drop_vector(fragment)
        self._drop_vector(following)
        fragment["text"] = f"{fragment['text']}\n\n{following['text']}"
        fragment["sourceText"] = f"{fragment['sourceText']}\n\n{following['sourceText']}"
        spans = [s for s in (fragment.get("sourceSpan"), following.get("sourceSpan")) if s]
        fragment["sourceSpan"] = {"start": min(s["start"] for s in spans), "end": max(s["end"] for s in spans)} if spans else None
        fragment["rewritten"] = bool(fragment.get("rewritten") or following.get("rewritten"))
        keywords = list(dict.fromkeys(fragment.get("aids", {}).get("keywords", []) + following.get("aids", {}).get("keywords", [])))[:8]
        fragment["aids"] = {**fragment.get("aids", {}), "keywords": keywords}
        fragment["edited"] = True
        self.repo.delete(following["pk"], following["sk"])
        self._reverify(fragment)
        self.repo.put(fragment)
        self.recount(fragment["documentId"])
        return self._fragment_public(fragment)

    def recount(self, doc_id: str) -> None:
        doc = self.repo.get("DOCUMENTS", doc_id)
        if not doc:
            return
        counts = {state: 0 for state in STATES}
        for fragment in self.repo.query(_doc_pk(doc_id), "FRG#"):
            counts[fragment["state"]] += 1
        doc["counts"] = counts
        self._save_doc(doc)

    # ---------------------------------------------------------------- vectors

    def _context(self, doc: dict, section_title: str, fragment: dict) -> str:
        aids = fragment.get("aids") or {}
        parts = [f"{doc['title']} > {section_title}", aids.get("title", ""), fragment["text"]]
        return "\n".join(p for p in parts if p)

    def _vector_key(self, fragment: dict) -> str:
        return f"{fragment['documentId']}#{fragment['version']}#{fragment['ordinal']}"

    def _index(self, doc: dict, fragments: list[dict]) -> int:
        """Embeds ``fragments`` and writes them to the vector store; marks them published."""
        if not fragments:
            return 0
        titles = {s["id"]: s["title"] for v in {int(f["version"]) for f in fragments} for s in self._sections(doc["id"], v)}

        def embed(fragment: dict) -> VectorRecord:
            section = titles.get(fragment["sectionId"], "")
            return VectorRecord(
                key=self._vector_key(fragment),
                vector=self.d.embedder.embed(self._context(doc, section, fragment)),
                metadata={
                    "text": fragment["text"],
                    "title": doc["title"][:100],
                    "source": f"{doc['title']} > {section}"[:150],
                    "documentTitle": doc["title"][:100],
                    "section": section[:100],
                    "collectionId": doc["collectionId"],
                    "documentId": doc["id"],
                    "fragmentId": fragment["id"],
                },
            )

        with ThreadPoolExecutor(max_workers=EMBED_THREADS) as pool:
            records = list(pool.map(embed, fragments))
        self.d.store().upsert(records)
        for fragment, record in zip(fragments, records):
            fragment.update(state="published", vectorKey=record.key, publishedAt=self.d.now(), updatedAt=self.d.now())
            self.repo.put(fragment)
        return len(records)

    def _unindex(self, fragments: list[dict]) -> int:
        keys = [f["vectorKey"] for f in fragments if f.get("vectorKey")]
        if keys:
            self.d.store().delete(keys)
        return len(keys)

    def publish(self, doc_id: str) -> dict:
        doc = self._doc(doc_id)
        version = int(doc["currentVersion"])
        mine = self._fragments(doc_id, version=version)
        approved = [f for f in mine if f["state"] == "approved"]
        others = [f for f in self._fragments(doc_id, states=("published",)) if int(f["version"]) != version]
        if not approved:
            raise ApiError(409, "CONFLICT", "No hay fragmentos aprobados para publicar")
        retired = 0
        if others:
            self._unindex(others)
            for fragment in others:
                for key in ("vectorKey", "publishedAt"):
                    fragment.pop(key, None)
                fragment.update(state="retired", updatedAt=self.d.now())
                self.repo.put(fragment)
            retired = len(others)
            for number in {int(f["version"]) for f in others}:
                old = self._version(doc_id, number)
                old["retiredAt"] = self.d.now()
                self.repo.put(old)
        batch = approved[:MAX_PUBLISH_PER_CALL]
        published = self._index(doc, batch) if doc.get("enabled", True) else self._mark_published_disabled(batch)
        doc["publishedVersion"] = version
        self._save_doc(doc)
        self.recount(doc_id)
        result = {"published": published, "retired": retired, "document": self._public(self._doc(doc_id))}
        if len(approved) > len(batch):
            result["remaining"] = len(approved) - len(batch)
        return result

    def _mark_published_disabled(self, fragments: list[dict]) -> int:
        """A disabled document keeps its fragments published but out of the store until it is enabled again."""
        for fragment in fragments:
            fragment.update(state="published", updatedAt=self.d.now())
            self.repo.put(fragment)
        return len(fragments)

    def unpublish(self, doc_id: str) -> dict:
        self._doc(doc_id)
        published = self._fragments(doc_id, states=("published",))
        removed = self._unindex(published)
        for fragment in published:
            for key in ("vectorKey", "publishedAt"):
                fragment.pop(key, None)
            fragment.update(state="approved", updatedAt=self.d.now())
            self.repo.put(fragment)
        self.recount(doc_id)
        return {"removed": removed}

    def restore(self, doc_id: str, number: int) -> dict:
        doc = self._doc(doc_id)
        self._version(doc_id, number)
        retired = self._fragments(doc_id, version=number, states=("retired",))
        if not retired:
            raise ApiError(409, "CONFLICT", "Esa versión no tiene fragmentos retirados para restaurar")
        live = [f for f in self._fragments(doc_id, states=("published",)) if int(f["version"]) != number]
        self._unindex(live)
        for fragment in live:
            for key in ("vectorKey", "publishedAt"):
                fragment.pop(key, None)
            fragment.update(state="retired", updatedAt=self.d.now())
            self.repo.put(fragment)
        count = self._index(doc, retired) if doc.get("enabled", True) else self._mark_published_disabled(retired)
        version = self._version(doc_id, number)
        version.pop("retiredAt", None)
        self.repo.put(version)
        doc["publishedVersion"] = number
        self._save_doc(doc)
        self.recount(doc_id)
        return {"published": count, "retired": len(live), "document": self._public(self._doc(doc_id))}

    # ----------------------------------------------------------------- search

    def search(self, body: dict) -> dict:
        query = _text_arg(body, "query", 1000)
        settings = self.settings()
        top_k = body.get("topK", settings["topK"])
        min_score = body.get("minScore", settings["minScore"])
        if not isinstance(top_k, int) or isinstance(top_k, bool) or not 1 <= top_k <= SEARCH_TOP_K_MAX:
            raise ApiError(422, "VALIDATION_ERROR", f"topK debe ser un entero de 1 a {SEARCH_TOP_K_MAX}")
        if not isinstance(min_score, (int, float)) or isinstance(min_score, bool) or not 0 <= min_score <= 1:
            raise ApiError(422, "VALIDATION_ERROR", "minScore debe ser un número de 0 a 1")
        collections = body.get("collections")
        flt = None
        if collections:
            if not isinstance(collections, list) or not all(isinstance(c, str) for c in collections):
                raise ApiError(422, "VALIDATION_ERROR", "collections debe ser una lista de ids")
            flt = {"collectionId": {"$in": collections}}
        hits = self.d.store().query(self.d.embedder.embed(query), top_k, flt)
        results = []
        for hit in hits:
            meta = hit.metadata or {}
            if hit.score < min_score or not meta.get("text"):
                continue
            results.append(
                {
                    "fragmentId": meta.get("fragmentId", hit.key),
                    "documentId": meta.get("documentId", ""),
                    "documentTitle": meta.get("documentTitle", meta.get("title", "")),
                    "section": meta.get("section", ""),
                    "text": meta["text"],
                    "score": round(hit.score, 4),
                }
            )
        return {"results": results, "thresholdUsed": min_score}

    # -------------------------------------------------------------- overview

    def overview(self) -> dict:
        docs = self.repo.query("DOCUMENTS")
        fragments = {state: 0 for state in STATES}
        for doc in docs:
            for state in STATES:
                fragments[state] += int((doc.get("counts") or {}).get(state, 0))
        return {
            "enabled": True,
            "provider": self.d.provider,
            "counts": {"collections": len(self.repo.query("COLLECTIONS")), "documents": len(docs), "fragments": fragments},
            "settings": self.settings(),
        }

    def store_info(self) -> dict:
        try:
            store = self.d.store()
        except PgVectorError as error:
            if error.code == "CONFIG_INVALID":
                return {"provider": self.d.provider, "status": "not_configured", "detail": "Falta configurar la conexión a PostgreSQL"}
            self._log_error("store build failed", error)
            return {"provider": self.d.provider, "status": "error", "detail": "No se pudo conectar con el almacén de vectores"}
        try:
            ok = store.ping()
        except Exception as error:  # noqa: BLE001
            self._log_error("store ping failed", error)
            ok = False
        if ok is False:
            return {"provider": self.d.provider, "status": "error", "detail": "No se pudo conectar con el almacén de vectores"}
        published = sum(int((d.get("counts") or {}).get("published", 0)) for d in self.repo.query("DOCUMENTS"))
        return {"provider": self.d.provider, "status": "ok", "detail": "El almacén responde", "vectorCount": published}

    def store_test(self) -> dict:
        checks = []

        def step(name: str, action) -> object:
            try:
                value = action()
                checks.append({"name": name, "ok": True, "detail": "Correcto"})
                return value
            except Exception as error:  # noqa: BLE001
                self._log_error(f"store test: {name}", error)
                checks.append({"name": name, "ok": False, "detail": "Falló; revisa los permisos y la configuración del almacén"})
                return None

        try:
            store = self.d.store()
        except PgVectorError as error:
            return {"ok": False, "detail": PG_MESSAGES.get(error.code, PG_MESSAGES["DATABASE_ERROR"]), "checks": [{"name": "Conexión", "ok": False, "detail": PG_MESSAGES.get(error.code, PG_MESSAGES["DATABASE_ERROR"])}]}
        if hasattr(store, "test_connection"):
            return self._pg_test(store)
        step("Conexión con el índice", store.ping)
        vector = step("Modelo de embeddings", lambda: self.d.embedder.embed("prueba de conexión"))
        if vector:
            key = f"__probe__#{self.d.new_id()}"
            step("Escritura", lambda: store.upsert([VectorRecord(key, vector, {"text": "probe"})]))
            step("Lectura", lambda: store.query(vector, 1))
            step("Borrado", lambda: store.delete([key]))
        return {"ok": all(c["ok"] for c in checks), "detail": "Todo funciona" if all(c["ok"] for c in checks) else "Algo falló", "checks": checks}

    def _pg_test(self, store) -> dict:
        """Maps PgVectorStore.test_connection() (stable codes, no credentials) to the tab's checks, in Spanish."""
        result = store.test_connection()
        checks = []
        for step in result.get("steps", []):
            name = PG_STEPS.get(step.get("name"), step.get("name", ""))
            code = step.get("code")
            checks.append({"name": name, "ok": bool(step.get("ok")), "detail": "Correcto" if step.get("ok") else PG_MESSAGES.get(code, PG_MESSAGES["DATABASE_ERROR"])})
        message = PG_MESSAGES.get(result.get("code"), PG_MESSAGES["DATABASE_ERROR"])
        if result.get("ok") and not (result.get("details") or {}).get("schemaReady"):
            message = PG_MESSAGES["TABLE_PENDING"]
        return {"ok": bool(result.get("ok")), "detail": message, "checks": checks}

    def save_store(self, body: dict) -> dict:
        if self.d.provider != "pgvector":
            raise ApiError(409, "NOT_APPLICABLE", f"La conexión solo se configura con pgvector; este despliegue usa {self.d.provider}")
        if not self.d.pg_secret_arn:
            raise ApiError(409, "NOT_CONFIGURED", "Este despliegue no tiene un secreto para la conexión (RAG_PGVECTOR_SECRET_ARN)")
        config = self._pg_config(body)
        client = self.d.secrets_client
        if client is None:
            import boto3

            client = boto3.client("secretsmanager")
        if not config.get("password"):
            try:
                config["password"] = load_config_from_secret(self.d.pg_secret_arn, client=client).get("password", "")
            except Exception:  # noqa: BLE001 - nothing saved yet: the person must type it
                config["password"] = ""
        if not config["password"]:
            raise ApiError(422, "VALIDATION_ERROR", "Escribe la contraseña de la base de datos")
        try:
            client.put_secret_value(SecretId=self.d.pg_secret_arn, SecretString=json.dumps(config))
        except Exception as error:  # noqa: BLE001
            self._log_error("saving the database secret failed", error)
            raise ApiError(502, "UPSTREAM_ERROR", "No se pudo guardar la conexión. Revisa los permisos del secreto.") from None
        self.d.reset_store()
        try:
            store = self.d.store()
            if hasattr(store, "ensure_schema") and store.test_connection().get("ok"):
                store.ensure_schema()
        except Exception as error:  # noqa: BLE001 - the tab shows the real state right after
            self._log_error("creating the knowledge table failed", error)
        return self.store_info()

    @staticmethod
    def _pg_config(body: dict) -> dict:
        def text(name: str, required: bool = True) -> str:
            value = body.get(name)
            if value is None or value == "":
                if required:
                    raise ApiError(422, "VALIDATION_ERROR", f"Falta el campo {name}")
                return ""
            if not isinstance(value, str) or len(value) > 256 or "\n" in value:
                raise ApiError(422, "VALIDATION_ERROR", f"El campo {name} no es válido")
            return value.strip()

        port = body.get("port", 5432)
        if isinstance(port, bool) or not isinstance(port, int) or not 0 < port < 65536:
            raise ApiError(422, "VALIDATION_ERROR", "El puerto debe ser un número entre 1 y 65535")
        ssl_mode = body.get("sslMode", "require")
        if ssl_mode not in SSL_MODES:
            raise ApiError(422, "VALIDATION_ERROR", "sslMode debe ser " + ", ".join(SSL_MODES))
        return {"host": text("host"), "port": port, "database": text("database"), "user": text("user"), "password": text("password", False), "sslMode": ssl_mode}


PG_STEPS = {"connect": "Conexión", "version": "Versión de PostgreSQL", "extension": "Extensión pgvector", "table": "Tabla de conocimiento", "privileges": "Permisos", "check": "Revisión"}
PG_MESSAGES = {
    "OK": "La conexión funciona y la tabla está lista",
    "TABLE_PENDING": "La conexión funciona. La tabla se crea al guardar la conexión o al publicar.",
    "CONNECTION_FAILED": "No se pudo conectar. Revisa el servidor, el puerto y la red.",
    "AUTH_FAILED": "Usuario o contraseña incorrectos",
    "DATABASE_NOT_FOUND": "La base de datos no existe",
    "SSL_ERROR": "Falló la conexión segura (SSL). Revisa el modo SSL del servidor.",
    "UNSUPPORTED_VERSION": "Se necesita PostgreSQL 12 o superior",
    "EXTENSION_NOT_ENABLED": "La extensión pgvector está disponible pero no activada: ejecuta CREATE EXTENSION vector",
    "EXTENSION_MISSING": "El servidor no tiene instalada la extensión pgvector",
    "PERMISSION_DENIED": "El usuario no tiene permisos suficientes sobre la tabla de conocimiento",
    "DIMENSION_MISMATCH": "La tabla existente tiene otra dimensión de vectores",
    "CONFIG_INVALID": "Falta configurar la conexión a PostgreSQL",
    "DATABASE_ERROR": "Falló la base de datos. Revisa la configuración del almacén.",
}


# ------------------------------------------------------------------ routing

ROUTES: list[tuple[str, re.Pattern, str, str]] = []


def _route(method: str, pattern: str, name: str, permission: str = "knowledge.manage") -> None:
    ROUTES.append((method, re.compile("^" + pattern + "$"), name, permission))


_route("GET", r"overview", "overview", "knowledge.view")
_route("GET", r"settings", "settings", "knowledge.view")
_route("PUT", r"settings", "save_settings")
_route("GET", r"collections", "list_collections", "knowledge.view")
_route("POST", r"collections", "create_collection")
_route("PUT", r"collections/(?P<id>[A-Z0-9]+)", "update_collection")
_route("DELETE", r"collections/(?P<id>[A-Z0-9]+)", "delete_collection")
_route("GET", r"documents", "list_documents", "knowledge.view")
_route("POST", r"documents", "create_document")
_route("GET", r"documents/(?P<id>[A-Z0-9]+)", "get_document", "knowledge.view")
_route("PUT", r"documents/(?P<id>[A-Z0-9]+)", "update_document")
_route("DELETE", r"documents/(?P<id>[A-Z0-9]+)", "delete_document")
_route("POST", r"documents/(?P<id>[A-Z0-9]+)/uploaded", "file_uploaded")
_route("POST", r"documents/(?P<id>[A-Z0-9]+)/versions", "new_version")
_route("POST", r"documents/(?P<id>[A-Z0-9]+)/reprocess", "reprocess")
_route("GET", r"documents/(?P<id>[A-Z0-9]+)/outline", "outline", "knowledge.view")
_route("POST", r"documents/(?P<id>[A-Z0-9]+)/process", "request_process")
_route("POST", r"documents/(?P<id>[A-Z0-9]+)/sections/(?P<section>s\d+)/process", "request_process_section")
_route("GET", r"documents/(?P<id>[A-Z0-9]+)/fragments", "list_fragments", "knowledge.view")
_route("POST", r"documents/(?P<id>[A-Z0-9]+)/publish", "publish")
_route("POST", r"documents/(?P<id>[A-Z0-9]+)/unpublish", "unpublish")
_route("POST", r"documents/(?P<id>[A-Z0-9]+)/versions/(?P<n>\d+)/restore", "restore")
_route("PUT", r"fragments/(?P<fid>[A-Z0-9_]+)", "edit_fragment")
_route("POST", r"fragments/approve", "approve_many")
_route("POST", r"fragments/(?P<fid>[A-Z0-9_]+)/approve", "approve_fragment")
_route("DELETE", r"fragments/(?P<fid>[A-Z0-9_]+)", "delete_fragment")
_route("POST", r"fragments/(?P<fid>[A-Z0-9_]+)/split", "split_fragment")
_route("POST", r"fragments/(?P<fid>[A-Z0-9_]+)/merge", "merge_fragment")
_route("POST", r"search", "search", "knowledge.view")
_route("GET", r"store", "store_info", "knowledge.view")
_route("POST", r"store/test", "store_test")
_route("PUT", r"store", "save_store")


def match(method: str, path: str) -> tuple[str, str, dict] | None:
    """``(handler name, permission, path parameters)`` of a route, or None."""
    for route_method, pattern, name, permission in ROUTES:
        found = pattern.match(path.strip("/"))
        if route_method == method and found:
            return name, permission, found.groupdict()
    return None


def dispatch(kn: Knowledge, name: str, params: dict, query: dict, body: dict, actor: str, status: dict):
    """Runs the handler ``name``; ``status`` receives an alternative HTTP status (202 for processing)."""
    if name == "overview":
        return kn.overview()
    if name == "settings":
        return kn.settings()
    if name == "save_settings":
        return kn.save_settings(body)
    if name == "list_collections":
        return kn.list_collections()
    if name == "create_collection":
        return kn.create_collection(body)
    if name == "update_collection":
        return kn.update_collection(params["id"], body)
    if name == "delete_collection":
        return kn.delete_collection(params["id"], query.get("cascade") == "true")
    if name == "list_documents":
        return kn.list_documents(query.get("collection"))
    if name == "create_document":
        return kn.create_document(body, actor)
    if name == "get_document":
        return kn.get_document(params["id"])
    if name == "update_document":
        return kn.update_document(params["id"], body)
    if name == "delete_document":
        return kn.delete_document(params["id"])
    if name == "file_uploaded":
        return kn.file_uploaded(params["id"])
    if name == "new_version":
        return kn.new_version(params["id"], body, actor)
    if name == "reprocess":
        return kn.reprocess(params["id"], actor)
    if name == "outline":
        return kn.outline(params["id"])
    if name == "request_process":
        status["code"] = 202
        return kn.request_process(params["id"], body)
    if name == "request_process_section":
        status["code"] = 202
        return kn.request_process_section(params["id"], params["section"], body)
    if name == "list_fragments":
        return kn.list_fragments(params["id"], query.get("section"), query.get("state"), query.get("version"))
    if name == "publish":
        return kn.publish(params["id"])
    if name == "unpublish":
        return kn.unpublish(params["id"])
    if name == "restore":
        return kn.restore(params["id"], int(params["n"]))
    if name == "edit_fragment":
        return kn.edit_fragment(params["fid"], body)
    if name == "approve_many":
        return kn.approve_many(body)
    if name == "approve_fragment":
        return kn.approve_fragment(params["fid"])
    if name == "delete_fragment":
        return kn.delete_fragment(params["fid"])
    if name == "split_fragment":
        return kn.split_fragment(params["fid"], body)
    if name == "merge_fragment":
        return kn.merge_fragment(params["fid"])
    if name == "search":
        return kn.search(body)
    if name == "store_info":
        return kn.store_info()
    if name == "store_test":
        return kn.store_test()
    if name == "save_store":
        return kn.save_store(body)
    raise ApiError(404, "NOT_FOUND", "Unknown route")


def build_deps_from_env() -> Deps:
    """The real AWS wiring used by the admin and worker Lambdas."""
    from .aws import DynamoRepo, S3Blobs, SqsQueue
    from .embeddings import BedrockEmbedder
    from .store import build_store

    store: dict = {}

    def get_store():
        if "value" not in store:
            if os.environ.get("RAG_PROVIDER") == "pgvector":
                from .factory import make_store_from_env

                value = make_store_from_env()
                try:
                    # Creates the table on first use; a restricted user that cannot is ignored (the table already exists)
                    value.ensure_schema()
                except Exception:  # noqa: BLE001
                    pass
                store["value"] = value
            else:
                store["value"] = build_store()
        return store["value"]

    vision_model = os.environ.get("RAG_VISION_MODEL_ID", "")
    return Deps(
        repo=DynamoRepo(),
        blobs=S3Blobs(),
        queue=SqsQueue(),
        embedder=BedrockEmbedder(),
        store=get_store,
        llm=lambda model_id: structure.BedrockLLM(model_id),
        vision=structure.BedrockVision(vision_model) if vision_model else None,
        provider=os.environ.get("RAG_PROVIDER", "s3vectors"),
        pg_secret_arn=os.environ.get("RAG_PGVECTOR_SECRET_ARN", ""),
        reset_store=store.clear,
        structuring_model_id=os.environ.get("RAG_STRUCTURING_MODEL_ID", ""),
        embedding_model_id=os.environ.get("RAG_EMBEDDING_MODEL_ID", ""),
        defaults={"topK": int(os.environ.get("RAG_TOP_K", "5")), "minScore": float(os.environ.get("RAG_MIN_SCORE", "0.3"))},
    )
