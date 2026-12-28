# MongoDB Atlas indexes (production hybrid search)

Locally, hybrid search scores chunks in-app (cosine + BM25), so no
index setup is needed. At scale, let Atlas do both legs:

## 1. Vector Search index on `chunks`

Atlas UI → your cluster → Atlas Search → Create Search Index →
JSON editor → collection `docugraph.chunks`:

```json
{
  "name": "chunk_vector_index",
  "type": "vectorSearch",
  "fields": [
    { "type": "vector", "path": "embedding", "numDimensions": 1536, "similarity": "cosine" },
    { "type": "filter", "path": "userId" },
    { "type": "filter", "path": "documentId" }
  ]
}
```

- `numDimensions` must match the embedding model:
  `text-embedding-3-small` = 1536, local hashing fallback = 384.
- The `filter` fields are what make per-user/per-document scoping
  happen *inside* the vector search instead of after it.

Then set in `server/.env`:

```env
ATLAS_VECTOR_INDEX=chunk_vector_index
```

## 2. Text index (keyword leg)

Mongoose creates this automatically from the schema
(`chunkSchema.index({ text: "text" })`). The keyword leg uses
`$text` search with `textScore` ranking — the Atlas equivalent of
the local BM25 leg.

## How the two legs merge

Both legs return their top 30 chunk ids; Reciprocal Rank Fusion
(`score = Σ 1 / (60 + rank)`) merges them into one ranking. RRF is
used because cosine scores (0–1) and text scores (unbounded) are not
comparable, while ranks always are. See
`server/src/services/hybridSearch.js`.
