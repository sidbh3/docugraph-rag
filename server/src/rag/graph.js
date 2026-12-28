/**
 * LangGraph wiring for the RAG pipeline.
 *
 *   START
 *     |
 *   queryUnderstanding
 *     |
 *   queryRewriting <-----------------------------+
 *     |                                          |
 *   documentRetrieval                            |
 *     |                                          |
 *   contextRelevanceChecking --(no relevant      |
 *     |                          chunks, retries |
 *     |                          left)-----------+
 *     | (relevant, or retries exhausted)
 *   answerGeneration <-----------+
 *     |                          |
 *   answerValidation --(not grounded, attempts left)
 *     |
 *   END
 *
 * The two conditional edges are what make this a graph instead of a
 * linear chain: retrieval can loop back for a better query, and
 * generation can loop back when validation catches unsupported
 * claims. Both loops are bounded, so the graph always terminates.
 */
import { StateGraph, START, END } from "@langchain/langgraph";
import { RagState } from "./state.js";
import { createNodes } from "./nodes.js";
import { hybridSearch } from "../services/hybridSearch.js";
import { env } from "../config/env.js";

// Regenerating more than twice rarely fixes grounding and only adds
// latency/cost; after that the answer ships with its validation
// result attached so the UI can show the warning.
const MAX_GENERATION_ATTEMPTS = 2;

/**
 * Compile the graph. `retriever` is injectable for tests;
 * production uses MongoDB hybrid search.
 */
export function buildRagGraph({ retriever = hybridSearch } = {}) {
  const nodes = createNodes({ retriever });

  return new StateGraph(RagState)
    .addNode("queryUnderstanding", nodes.queryUnderstanding)
    .addNode("queryRewriting", nodes.queryRewriting)
    .addNode("documentRetrieval", nodes.documentRetrieval)
    .addNode("contextRelevanceChecking", nodes.contextRelevanceChecking)
    .addNode("answerGeneration", nodes.answerGeneration)
    .addNode("answerValidation", nodes.answerValidation)

    .addEdge(START, "queryUnderstanding")
    .addEdge("queryUnderstanding", "queryRewriting")
    .addEdge("queryRewriting", "documentRetrieval")
    .addEdge("documentRetrieval", "contextRelevanceChecking")

    // Relevance gate: retry with a rewritten query while retries
    // remain (the node increments rewriteRetries when it wants a
    // retry); otherwise proceed — answerGeneration will abstain if
    // there is still no relevant context.
    .addConditionalEdges("contextRelevanceChecking", (state) =>
      state.needsRetrieval &&
      state.relevantChunks.length === 0 &&
      state.rewriteRetries > 0 &&
      state.rewriteRetries <= env.maxRewriteRetries &&
      // Only loop if the relevance node just asked for a retry,
      // which it signals by incrementing the counter. Once retries
      // are exhausted it stops incrementing and we fall through.
      state.trace.at(-1)?.detail.includes("retrying")
        ? "queryRewriting"
        : "answerGeneration",
    )

    .addEdge("answerGeneration", "answerValidation")

    // Validation gate: regenerate once with the issues as feedback.
    .addConditionalEdges("answerValidation", (state) =>
      state.validation &&
      !state.validation.grounded &&
      state.generationAttempts < MAX_GENERATION_ATTEMPTS
        ? "answerGeneration"
        : END,
    )
    .compile();
}

// One compiled graph for the whole process: compilation is pure
// wiring, all per-request data travels in the state object.
let compiledGraph = null;

/**
 * Run one question through the full graph.
 * @returns the final state (answer, citations, validation, trace, ...)
 */
export async function runRag({ question, userId, documentIds = [], history = [] }) {
  compiledGraph ??= buildRagGraph();
  return compiledGraph.invoke(
    { question, userId, documentIds, history },
    // Hard stop well above the worst legitimate path
    // (3 retrieval passes x 4 nodes + 2 generation passes x 2 nodes).
    { recursionLimit: 30 },
  );
}
