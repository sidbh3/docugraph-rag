# DocuGraph AI — MERN RAG with LangGraph, LangChain, Hybrid Search & OCR

Chat with your documents. Upload PDFs (including scanned ones), DOCX,
TXT/CSV or images; ask questions; get answers grounded **only** in your
documents, with citations — and an honest *"I could not find that in your
documents"* when the answer isn't there.

Built with the **MERN stack** (MongoDB · Express · React · Node.js),
**LangChain** (prompts, chat model, embeddings, text splitting) and
**LangGraph** (the six-node pipeline below, with retry loops).

## The LangGraph pipeline

```mermaid
flowchart TD
    START([START]) --> U[1. Query understanding<br/>intent · entities · follow-up resolution]
    U --> R[2. Query rewriting<br/>keyword-rich query + sub-queries]
    R --> D[3. Document retrieval<br/>hybrid search: vector + BM25, RRF fusion]
    D --> C[4. Context relevance checking<br/>can these chunks answer it?]
    C -->|no relevant chunks,<br/>retries left| R
    C -->|relevant, or retries exhausted| G[5. Answer generation<br/>grounded answer + citations]
    G --> V[6. Answer validation<br/>every claim supported?]
    V -->|not grounded,<br/>attempts left| G
    V -->|grounded| END([END])
```

The two conditional edges are the point of using a graph instead of a
linear chain:

- **Relevance loop** — if retrieval returns nothing usable, the query is
  rewritten (broadened, synonyms, exact entities kept) and retrieval runs
  again, up to `MAX_REWRITE_RETRIES` times.
- **Validation loop** — if the answer contains claims the context doesn't
  support, it is regenerated with the specific issues as feedback.

Every answer returns its full **node trace**, citations and validation
verdict; the UI renders all three, so the pipeline is never a black box.

## Features

| Area | Implementation |
| --- | --- |
| Auth | JWT + bcrypt, every query scoped to the owner |
| Upload | PDF · DOCX · TXT · MD · CSV · JSON · PNG/JPG/WEBP, 15 MB cap |
| Text extraction | `pdf-parse` (page-aware) · `mammoth` for DOCX |
| **OCR** | Tesseract.js locally — images directly; scanned PDF pages are rendered to PNG and OCR'd automatically (`text` / `ocr` / `mixed` recorded per document) |
| Chunking | LangChain `RecursiveCharacterTextSplitter`, 900 chars / 150 overlap, page numbers kept for citations |
| Embeddings | LangChain `OpenAIEmbeddings` (`text-embedding-3-small`) with a key; local 384-dim feature-hashing fallback without one |
| **Hybrid search** | Vector cosine **+** BM25 keyword ranking, fused with **Reciprocal Rank Fusion**; optional Atlas `$vectorSearch` + `$text` path ([docs](docs/atlas-indexes.md)) |
| LLM | LangChain `ChatOpenAI` (any OpenAI-compatible endpoint via `OPENAI_BASE_URL`); zero-key extractive fallback |
| Safety | Context treated as data, not instructions (prompt-injection defence); abstention instead of hallucination; number-grounding check in validation |
| Tests | `node:test` unit tests for BM25/RRF/embeddings, extraction/chunking, and the full graph (answer, retry-then-abstain, chitchat-skip) |

### Zero-key demo mode

No API key? The app still runs end-to-end: local embeddings, BM25 hybrid
search, heuristic query understanding/rewriting/relevance/validation, and
**extractive answers** (verbatim sentences from your documents with
citations — incapable of hallucinating, less fluent). Add
`OPENAI_API_KEY` and every node switches to its LLM implementation with
no code change. `GET /api/health` shows which mode is active.

## Quick start

```bash
git clone https://github.com/sidbh3/docugraph-rag.git
cd docugraph-rag
npm install

cp .env.example server/.env   # edit MONGODB_URI / JWT_SECRET / OPENAI_API_KEY

docker compose up -d          # local MongoDB (or use Atlas)
npm run dev                   # API :5000 + React :5173
```

Open http://localhost:5173, register, upload a document, wait for
**READY**, ask away.

```bash
npm test          # server unit tests (no DB or key needed)
npm run build     # production client build
```

## API

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/api/health` | DB status, LLM/embedding/search mode |
| `POST` | `/api/auth/register` · `/api/auth/login` | Returns JWT |
| `GET` | `/api/auth/me` | Current user |
| `POST` | `/api/documents` | Upload (`file` field) → `202`, ingestion runs in background |
| `GET` | `/api/documents` | List with status (`PROCESSING`/`READY`/`FAILED`), chunk count, extraction method |
| `DELETE` | `/api/documents/:id` | Deletes document **and** its chunks |
| `POST` | `/api/chat/ask` | `{ question, chatId?, documentIds? }` → answer, citations, validation, trace |
| `GET` | `/api/chat` · `/api/chat/:id` · `DELETE /api/chat/:id` | Thread management |

## Project structure

```
docugraph-rag/
├── client/                  React + Vite UI (documents, chat, trace view)
│   └── src/App.jsx
├── server/
│   ├── src/
│   │   ├── rag/             ★ the LangGraph pipeline
│   │   │   ├── state.js       state schema (append-only trace)
│   │   │   ├── nodes.js       the six nodes (LLM + heuristic paths)
│   │   │   ├── graph.js       wiring + conditional retry edges
│   │   │   └── prompts.js     LangChain prompt templates
│   │   ├── services/
│   │   │   ├── extraction.js  PDF/DOCX/text + scanned-page OCR routing
│   │   │   ├── ocr.js         Tesseract worker (reused across pages)
│   │   │   ├── chunking.js    LangChain recursive splitter
│   │   │   ├── embeddings.js  OpenAI / local hashing providers
│   │   │   ├── hybridSearch.js vector + BM25 + RRF (local & Atlas paths)
│   │   │   └── ingestion.js   extract → chunk → embed → store
│   │   ├── models/          User · Document · Chunk · Chat (Mongoose)
│   │   └── routes/          auth · documents · chat
│   └── tests/               node:test suites
├── docs/atlas-indexes.md    Atlas Vector Search setup
└── docker-compose.yml       local MongoDB
```

## Design decisions worth discussing

- **Why hybrid search?** Vector search understands meaning but misses exact
  strings (invoice numbers, error codes, names). BM25 nails exact terms
  but doesn't know "car" ≈ "automobile". RRF fusion gets both, and because
  it merges *ranks*, the incompatible score scales never need normalising.
- **Why a relevance node before generation?** Most RAG hallucinations
  start as retrieval failures. Checking relevance first lets the graph
  retry with a better query — and abstain honestly if it still fails.
- **Why validate after generation?** Grounding is checked, not assumed:
  citation presence, numbers appearing verbatim in context, and (with an
  LLM) claim-by-claim support. Failures loop back with feedback.
- **Chunk size 900/150** — large enough for a complete idea, small enough
  for precise retrieval; overlap keeps boundary sentences whole in at
  least one chunk.
- **Embeddings stored with their model name** — vectors from different
  models are never compared, so switching providers can't silently
  corrupt retrieval quality.
- **Known limits** — in-app hybrid search caps candidates at 3,000 chunks
  per user (use the Atlas path beyond that); OCR is capped at 30 pages
  per document; ingestion is in-process (move to a queue like BullMQ at
  scale — the function boundary is already queue-shaped).

## Environment variables

See [`.env.example`](.env.example). The important ones: `MONGODB_URI`,
`JWT_SECRET`, `OPENAI_API_KEY` (optional), `OPENAI_MODEL`,
`EMBEDDING_MODEL`, `ATLAS_VECTOR_INDEX` (optional), `RETRIEVAL_TOP_K`,
`MAX_REWRITE_RETRIES`.

---

Built by [Siddharth Bhatia](https://github.com/sidbh3) — Full Stack
Developer (MERN) building production-minded GenAI applications.
