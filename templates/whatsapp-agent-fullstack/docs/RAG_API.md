# Knowledge API contract (stages 3-5)

Fixed contract shared by the backend, the frontend tab and the pgvector work. If something
must change, change it HERE first (section "Deviations" at the end) and keep the rest intact.

Conventions (same as the other admin APIs): base `/admin/agent/knowledge`, one Lambda
`knowledge-admin` behind ONE proxy resource `/admin/agent/knowledge/{proxy+}` (ANY, protected by
the authorizer, CORS as the rest) so the stack keeps its resource budget (limit 500, now 442).
Success: `{ "success": true, "data": ... }`. Error: `{ "error": { "code", "message" } }` with the
usual statuses (401/403/404/409/422/429/502). Reading needs the `agent` page plus `knowledge.view`;
changing needs `knowledge.manage` (both added to `common/access`, shown in Roles, developer holds
all). Ids are opaque strings (ULID-like). Dates ISO 8601 UTC.

## Entities (see RAG_DESIGN.md)

```
Collection { id, name, description, instructions, createdAt, documentCount }
Document   { id, collectionId, title, kind: "file"|"text"|"faq", tags[], mode: "literal"|"reformat",
             enabled, status: "uploaded"|"extracting"|"ready"|"error", error?, currentVersion,
             fileName?, mimeType?, size?, sectionCount, counts: {draft,verified,review,blocked,approved,published,retired},
             createdAt, updatedAt }
Section    { id, documentId, index, title, level, chars, estimatedTokens, state: "pending"|"processing"|"done"|"error", error? }
Fragment   { id, documentId, sectionId, version, text, sourceText, sourceSpan:{start,end}|null,
             state: "draft"|"verified"|"review"|"blocked"|"approved"|"published"|"retired",
             checks: [{ type: "numbers"|"entities"|"overlap"|"size"|"duplicate", ok, detail }],
             aids: { title, summary, keywords[], questions[] }, edited: bool, updatedAt }
```

`sourceText` is the exact text cut from the original (literal mode: `text == sourceText` unless
the person edited it; `sourceSpan` locates it). In reformat mode `text` is the model's rewrite and
`sourceText` the original it came from.

## Routes

Overview and settings
- `GET  /overview` -> `{ enabled, provider: "s3vectors"|"pgvector", counts:{collections,documents,fragments:{...states}}, settings }`
- `GET  /settings` / `PUT /settings` -> `{ topK, minScore, chunkTokens, citeSources, structuringModelId, embeddingModelId(read-only) }`

Collections
- `GET /collections` -> `Collection[]`; `POST /collections {name, description?, instructions?}` -> `Collection`
- `PUT /collections/{id}`; `DELETE /collections/{id}` (409 unless empty or `?cascade=true`)

Documents
- `GET /documents?collection={id}` -> `Document[]`
- `POST /documents {collectionId, title, kind, tags?, mode?, fileName?, mimeType?, size?, text?}`
  -> `{ document, upload? }`; for `kind:"file"` `upload` is `{ url, method:"PUT", headers }` (presigned,
  size and type limited); for `text`/`faq` the `text` is stored directly and extraction runs at once.
  `faq` text is `Q: ...\nA: ...` pairs separated by blank lines.
- `POST /documents/{id}/uploaded` -> `Document` (file landed in the bucket; queues extraction, status `extracting`)
- `GET /documents/{id}` -> `{ document, versions:[{version,fileName,size,createdAt,createdBy,retiredAt?}], sections: Section[] }`
- `PUT /documents/{id} {title?, tags?, enabled?, mode?, collectionId?}`; `DELETE /documents/{id}` (removes originals, fragments and vectors)
- `POST /documents/{id}/versions {fileName,mimeType,size}` -> `{ document, upload }` (a new version; the old one is retired at publish)

Processing (per section, on demand; nothing is sent to the model unless asked)
- `GET  /documents/{id}/outline` -> `{ sections: Section[], estimate:{ inputTokens, outputTokens, costUsd } }` (no model call)
- `POST /documents/{id}/process {sections: string[] | "all" | "next:N", mode?}` -> `202 { queued: number, estimate }`;
  each section runs independently and saves its fragments as drafts; poll `GET /documents/{id}`.
- `POST /documents/{id}/sections/{sectionId}/process` (single section, same body-less)

Fragments (review)
- `GET  /documents/{id}/fragments?section={id}&state={state}` -> `Fragment[]`
- `PUT  /fragments/{id} {text, aids?}` -> `Fragment` (re-verified; `edited:true`)
- `POST /fragments/{id}/approve` ; `POST /fragments/approve {ids?:[], sectionId?, documentId?, onlyVerified?:bool}` -> `{ approved:n }`
  (`blocked` fragments are never approved; `review` ones only when the ids are named explicitly)
- `DELETE /fragments/{id}`; `POST /fragments/{id}/split {at}`; `POST /fragments/{id}/merge` (with the next one)

Publish (only approved fragments are embedded and written to the store)
- `POST /documents/{id}/publish` -> `{ published:n, retired:n, document }`
- `POST /documents/{id}/unpublish` -> `{ removed:n }` ; `POST /documents/{id}/versions/{n}/restore`

Search test and store
- `POST /search {query, collections?, topK?, minScore?}` -> `{ results:[{ fragmentId, documentId, documentTitle, section, text, score }], thresholdUsed }`
- `GET  /store` -> `{ provider, status:"ok"|"error"|"not_configured", detail, vectorCount? }`
- `POST /store/test` -> `{ ok, detail, checks:[{name, ok, detail}] }`
- `PUT  /store {host, port, database, user, password?, sslMode}` (pgvector only; the password goes to Secrets Manager,
  is never returned; omit `password` to keep it)

## Async work

Extraction and processing run in a worker Lambda fed by an SQS queue (+ DLQ), one message per
document extraction or per section. Status lives in DynamoDB (`status`, section `state`).

## Deviations

Stage 3 backend (all additive, nothing removed or renamed):
- `Document` also returns `publishedVersion` (version whose fragments are live, absent until the first publish) and `extraction` (`"text"` | `"vision"`).
- `POST /fragments/approve` also returns `skipped` (fragments left as they were); `POST /documents/{id}/publish` returns `remaining` when more than 300 approved fragments are waiting (call it again).
- `POST /fragments/{id}/split` returns `{ fragments: [first, second] }`; `GET /documents/{id}/fragments` accepts `&version=N` (default: the current version).
- `POST /documents/{id}/versions` also accepts `{text}` for `text`/`faq` documents (no upload, answers `{document}`).
- `PUT /settings`: `structuringModelId` is read-only in practice: it only accepts the deployed value (IAM allows exactly that model); change it with `RAG_STRUCTURING_MODEL_ID` and a deploy. `citeSources=false` hides the source in what the agent's search tool returns.
- `PUT /fragments/{id}` on an `approved`/`published` fragment takes it back to `verified`/`review`/`blocked` and removes its vector.
- Disabling a document removes its vectors but keeps its fragments `published`; enabling it indexes them again.
- Unpublish returns the fragments to `approved`; `PUT /store` answers `409 NOT_APPLICABLE` on s3vectors.
- Not built: the model-proposed outline for documents with no headings (the outline falls back to size-based sections).

Integration:
- New route `POST /documents/{id}/reprocess` -> `{ document }`: reads the current version again and drops its unpublished fragments (409 if the version is published: unpublish first or upload a new version). The tab's "Reprocesar" uses it.
- pgvector: `GET /store` answers `not_configured` until the secret holds a valid connection. `POST /store/test` runs the read-only diagnosis (checks: Conexión, Versión de PostgreSQL, Extensión pgvector, Tabla de conocimiento, Permisos) and says when the table is still to be created. `PUT /store` writes the connection JSON into the deployed secret (`RAG_PGVECTOR_SECRET_ARN`; the admin Lambda has Get and Put on that secret only), keeps the saved password when `password` is omitted (422 on first save without it), creates the table, and returns the same body as `GET /store`. The search and worker Lambdas pick the new connection up on their next cold start.
