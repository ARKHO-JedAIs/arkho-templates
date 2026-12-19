# Knowledge base (RAG) - design

Status: built. This is the design the module follows; `RAG_API.md` has the contract and
`RAG_PGVECTOR.md` the Postgres option. It is optional: the `rag` question of the template (or
`RAG_PROVIDER` in `backend/.env`) turns it on.

## Goal

The business uploads documents; the agent answers from them. Everything is controlled from one
tab, **Agente IA > Conocimiento**, and nothing the agent says may come from text that is not in
what the business uploaded.

## Principles

1. **Faithful by construction.** The model points, it does not write. In the default (literal)
   mode the stored text of a fragment is cut from the source by the system; the model only says
   which spans of the source form each fragment. Anything the model generates (title, summary,
   keywords, questions) is a search aid: it is never shown as content and never used as the answer.
2. **Verify, do not trust.** Claude 5.x models do not accept `temperature`, so determinism cannot
   be forced. Fragments are checked by code (below) and a red fragment cannot be published.
3. **Draft, then publish.** Only published fragments are embedded and written to the vector store.
   A draft never reaches an answer.
4. **Review in pieces.** Nothing forces a whole document through the model at once.
5. **No fixed cost.** No VPC, NAT or database is created by the template.

## Data model

All metadata lives in one DynamoDB table (`knowledge`, single table, on-demand); original files and
extracted text in a private S3 bucket (`knowledge`); vectors in the chosen store.

| Entity | Key | Main fields |
|---|---|---|
| Collection | `COL#<id>` | name, description, instructions (optional), tags |
| Document | `DOC#<id>` | collectionId, title, tags, mode (`literal`/`reformat`), status, currentVersion, validFrom/validTo (optional) |
| Version | `DOC#<id>` / `VER#<n>` | s3Key of the original, fileHash, size, mimeType, createdAt, createdBy, retiredAt |
| Section | `DOC#<id>` / `SEC#<n>#<i>` | title, level, span in the extracted text, state, lastRunAt |
| Fragment | `DOC#<id>` / `FRG#<n>#<i>` | sectionId, text, sourceSpan, aids (title, summary, keywords, questions), checks, state, vectorKey |

Fragment states: `draft` -> (`verified` \| `review` \| `blocked`) -> `approved` -> `published` -> `retired`.

- `verified` (green): every check passed.
- `review` (yellow): a check found a difference; needs an explicit approval.
- `blocked` (red): something is not in the source; cannot be approved until edited.
- `retired`: belonged to a version that was replaced.

Vector keys are deterministic: `<docId>#<version>#<fragmentIndex>`, so a document or a version is
deleted by key without a metadata filter (S3 Vectors deletes by key).

## Pipeline

```
upload -> store original -> extract text -> outline -> (user picks sections) -> structure
       -> verify -> draft -> review/edit -> approve -> publish (embed + upsert) -> search
```

1. **Upload.** Presigned PUT to the private bucket; the web registers the document and gets its id.
2. **Extract.** Text, Markdown and HTML directly; Word with a converter that keeps headings and
   tables; PDF per page; Excel/CSV one row per record repeating the headers. A scanned PDF or an
   image is read page by page as images by the vision model (it already exists, `AGENT_VISION_MODEL_ID`).
3. **Outline.** Sections come from headings with no model call; the model proposes them only when
   there are none. The person sees the outline and its cost estimate before any structuring.
4. **Structure** (per section, on demand: one, the next five, or all). Literal mode asks the model
   for spans; reformat mode lets it rewrite and is checked harder.
5. **Verify** (code, no model):
   - every number, date, amount, email, URL, code and proper name of the fragment exists in the source;
   - every sentence has high n-gram containment in the source;
   - the fragment is not empty, not a duplicate of another fragment, and within the size limits.
6. **Review.** The tab shows the original and the fragment side by side, with the differences marked.
   A fragment can be edited, split, merged, deleted or approved.
7. **Publish.** Approved fragments are embedded (Bedrock) and upserted. A new version of a document
   retires the previous version's vectors in the same step; rolling back restores them.
8. **Search.** The agent calls the `search_knowledge` tool; see below.

Each section is processed independently and its state is saved, so a run can stop and resume, and
what is approved can be published without waiting for the rest of the document.

## Chunking rules

- By structure (headings and sections), about 500-800 tokens with a small overlap; tables and
  question-answer pairs are never split.
- Every fragment carries its context line ("Document > Section") for the embedding.
- Excel/CSV: one fragment per row with the column names repeated.
- FAQ and pasted text: one question with its answer per fragment.

## Vector store

One interface, two implementations:

```
upsert(vectors)    delete(keys)    query(vector, topK, filter)    ping()
```

| | S3 Vectors (default) | pgvector |
|---|---|---|
| Created by the template | vector bucket + index (CloudFormation) | nothing: the business brings a Postgres |
| Cost | pay per use | the customer's |
| Connection | IAM | secret in Secrets Manager, SSL required |
| Network | none | public endpoint; "bring your own VPC" mode later |
| Filters | metadata filters | SQL, hybrid (vector + keyword) possible |

The embedding model (default Titan Text Embeddings v2, 1024 dimensions) is a setting; changing it
changes the dimension, so it forces a full re-index and the tab says so.

## Search and answering

- `search_knowledge(query, collections?)` runs in its own Lambda (`knowledge-search`) invoked by the
  agent; the agent never touches the store or the network of the database.
- It returns the original text of the top fragments with document, section and score; fragments under
  the minimum score are dropped.
- The agent answers only from what it got. With nothing relevant it says it does not have that
  information. Citing the source is a setting.
- Second net on the answer: the Guardrails tab can turn on the Bedrock contextual grounding check.

## Permissions

- `knowledge.view`: see the tab and run test searches.
- `knowledge.manage`: upload, process, edit, approve, publish and delete.
- The tab belongs to the Agente IA screen, so its page permission (`agent`) applies too.

## API (all under `/admin/agent/knowledge`)

Collections and documents (CRUD), `POST .../documents/{id}/upload-url`, `GET .../documents/{id}/outline`,
`POST .../documents/{id}/process` (sections), `GET .../documents/{id}/fragments`, fragment edit and
approve, `POST .../publish`, `POST .../search` (test), `GET/PUT .../settings`, `POST .../store/test`.

## The Conocimiento tab

1. **Fuentes**: collections and documents with type, status, fragments and date; enable/disable without
   deleting; reprocess; delete.
2. **Agregar**: files (several at once), pasted text, FAQ entry.
3. **Revisar**: outline with per-section processing, side by side original/fragment, the checks, the
   progress ("12 of 40 approved"), approve and publish.
4. **Probar búsqueda**: a question and the fragments it returns with source and score.
5. **Ajustes**: embedding model, fragment size, results, minimum score, cite sources, reformat model.
6. **Almacén**: S3 Vectors or pgvector, test connection, usage and estimated cost.

## Open decisions

- Literal mode as the default and reformat as a per-document exception (proposed).
- The check on numbers only warns (yellow) and the person decides, except what is not in the source (red).
- Structuring model: Claude Haiku 5.5, adjustable in the tab.

## Stages

1. This document, reviewed.
2. S3 Vectors store + `knowledge-search` + `search_knowledge` tool, tested against AWS.
3. Ingestion (extract, outline, structure, verify) in literal mode.
4. The tab.
5. pgvector, tested against a local container, plus the connection test.
6. Ported to the `whatsapp-agent-fullstack` and `web-agent-fullstack` templates.
