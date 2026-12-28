/**
 * LangGraph state schema.
 *
 * The state is the single object that flows through all six nodes.
 * Each node reads what it needs and returns ONLY the fields it
 * changes; LangGraph merges the partial update into the state.
 *
 * `trace` uses an append reducer so every node visit (including
 * retries) is recorded in order — that trace is returned to the UI
 * and stored with the chat, making each answer fully auditable.
 */
import { Annotation } from "@langchain/langgraph";

// Last-write-wins field with a default. LangGraph only applies the
// default when a reducer is present, so every scalar field uses this.
const field = (defaultValue) =>
  Annotation({
    reducer: (_previous, next) => next,
    // Clone arrays/objects so runs never share mutable defaults.
    default: () =>
      defaultValue && typeof defaultValue === "object"
        ? structuredClone(defaultValue)
        : defaultValue,
  });

export const RagState = Annotation.Root({
  // --- Input (set once when the graph is invoked) ---
  question: Annotation(),
  userId: Annotation(),
  documentIds: field([]),
  history: field([]),

  // --- Node 1: query understanding ---
  intent: field("factoid"),
  entities: field([]),
  needsRetrieval: field(true),
  standaloneQuestion: field(""),

  // --- Node 2: query rewriting ---
  rewrittenQuery: field(""),
  subQueries: field([]),

  // --- Node 3: document retrieval ---
  retrievedChunks: field([]),

  // --- Node 4: context relevance checking ---
  relevantChunks: field([]),
  relevanceScore: field(0),
  relevanceReason: field(""),
  // How many times we have looped back to rewrite + re-retrieve.
  rewriteRetries: field(0),

  // --- Node 5: answer generation ---
  answer: field(""),
  citations: field([]),
  generationAttempts: field(0),

  // --- Node 6: answer validation ---
  validation: field(null),

  // --- Observability: append-only node trace ---
  trace: Annotation({
    reducer: (previous, next) => [...previous, ...next],
    default: () => [],
  }),
});
