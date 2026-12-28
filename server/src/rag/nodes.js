/**
 * The six LangGraph nodes of the RAG pipeline.
 *
 *   1. queryUnderstanding       What is the user actually asking?
 *   2. queryRewriting           Turn it into good search queries.
 *   3. documentRetrieval        Hybrid search over the user's chunks.
 *   4. contextRelevanceChecking Can these chunks answer it? If not,
 *                               loop back to (2) with feedback.
 *   5. answerGeneration         Grounded answer with citations.
 *   6. answerValidation         Is every claim supported? If not,
 *                               loop back to (5) with feedback.
 *
 * Every node has two implementations behind one interface:
 * - LLM path (LangChain prompts) when an API key is configured.
 * - Deterministic heuristic path for zero-key demo mode and tests.
 * The graph wiring in graph.js is identical either way.
 */
import { invokeJson, invokeText } from "../services/llm.js";
import {
  answerPrompt,
  formatContext,
  formatHistory,
  queryRewritingPrompt,
  queryUnderstandingPrompt,
  relevancePrompt,
  validationPrompt,
} from "./prompts.js";
import { excerpt, tokenize } from "../utils/text.js";
import { env } from "../config/env.js";

const traceEntry = (node, detail) => [{ node, detail }];

/* ------------------------------------------------------------------ */
/* Node 1 — Query understanding                                        */
/* ------------------------------------------------------------------ */

function heuristicUnderstanding(state) {
  const question = state.question.trim();
  const lower = question.toLowerCase();

  // Greetings/small talk should not trigger a document search.
  const isChitchat =
    /^(hi|hello|hey|thanks|thank you|bye|good (morning|afternoon|evening))\b/.test(lower) &&
    question.length < 40;

  const intent = isChitchat
    ? "chitchat"
    : /\b(compare|difference|versus|vs\.?)\b/.test(lower)
      ? "comparison"
      : /\b(summar|overview|tldr|gist)\b/.test(lower)
        ? "summary"
        : /\b(list|what are|which)\b/.test(lower)
          ? "list"
          : /\b(why|how does|explain)\b/.test(lower)
            ? "explanation"
            : "factoid";

  // Entities: quoted phrases and Capitalised Sequences are usually the
  // exact terms keyword search must not lose.
  const entities = [
    ...new Set([
      ...(question.match(/"([^"]+)"/g) || []).map((match) => match.replace(/"/g, "")),
      ...(question.match(/\b[A-Z][a-zA-Z0-9]+(?:\s+[A-Z][a-zA-Z0-9]+)*/g) || []),
    ]),
  ].filter((entity) => !/^(What|How|Why|When|Where|Who|Which|The|Is|Are|Do|Does)$/.test(entity));

  // Follow-ups ("what about its pricing?") are meaningless alone, so
  // the previous user question is prepended for retrieval purposes.
  const lastUserTurn = [...(state.history || [])].reverse().find((m) => m.role === "user");
  const looksLikeFollowUp =
    /\b(it|its|that|this|they|them|those|these)\b/.test(lower) || question.split(/\s+/).length <= 4;
  const standaloneQuestion =
    looksLikeFollowUp && lastUserTurn
      ? `${lastUserTurn.content} — follow-up: ${question}`
      : question;

  return {
    intent,
    entities,
    needsRetrieval: !isChitchat,
    standaloneQuestion,
  };
}

async function queryUnderstanding(state) {
  const llmResult = await invokeJson(
    "You are a precise query-analysis component.",
    await queryUnderstandingPrompt.format({
      history: formatHistory(state.history),
      question: state.question,
    }),
  ).catch(() => null);

  const result =
    llmResult && typeof llmResult.standaloneQuestion === "string"
      ? {
          intent: llmResult.intent || "factoid",
          entities: Array.isArray(llmResult.entities) ? llmResult.entities : [],
          needsRetrieval: llmResult.needsRetrieval !== false,
          standaloneQuestion: llmResult.standaloneQuestion || state.question,
        }
      : heuristicUnderstanding(state);

  return {
    ...result,
    trace: traceEntry(
      "queryUnderstanding",
      `intent=${result.intent}, entities=[${result.entities.join(", ")}], ` +
        `needsRetrieval=${result.needsRetrieval}`,
    ),
  };
}

/* ------------------------------------------------------------------ */
/* Node 2 — Query rewriting                                            */
/* ------------------------------------------------------------------ */

function heuristicRewrite(state) {
  const base = state.standaloneQuestion || state.question;
  const isRetry = state.rewriteRetries > 0;

  // On a retry the first query clearly missed, so broaden: keep the
  // content keywords + entities and drop question phrasing.
  const rewrittenQuery = isRetry
    ? [...new Set([...tokenize(base), ...state.entities.map((e) => e.toLowerCase())])].join(" ")
    : base;

  // Multi-part questions ("pricing and refund policy") retrieve
  // better as separate sub-queries whose results are merged.
  const parts = base
    .split(/\band\b|;/i)
    .map((part) => part.trim())
    .filter((part) => part.split(/\s+/).length >= 3);
  const subQueries = parts.length > 1 ? parts.slice(0, 3) : [];

  return { rewrittenQuery, subQueries };
}

async function queryRewriting(state) {
  const isRetry = state.rewriteRetries > 0;
  const feedback = isRetry
    ? `Previous attempt retrieved irrelevant context (${state.relevanceReason || "low relevance"}). ` +
      "Broaden the query: use synonyms and drop overly specific phrasing, but keep exact names/IDs."
    : "";

  const llmResult = await invokeJson(
    "You are a search-query rewriting component.",
    await queryRewritingPrompt.format({
      question: state.question,
      standaloneQuestion: state.standaloneQuestion || state.question,
      intent: state.intent,
      entities: state.entities.join(", ") || "(none)",
      feedback,
    }),
  ).catch(() => null);

  const result =
    llmResult && typeof llmResult.rewrittenQuery === "string" && llmResult.rewrittenQuery
      ? {
          rewrittenQuery: llmResult.rewrittenQuery,
          subQueries: Array.isArray(llmResult.subQueries)
            ? llmResult.subQueries.slice(0, 3)
            : [],
        }
      : heuristicRewrite(state);

  return {
    ...result,
    trace: traceEntry(
      "queryRewriting",
      `${isRetry ? `retry ${state.rewriteRetries}: ` : ""}"${result.rewrittenQuery}"` +
        (result.subQueries.length ? ` + ${result.subQueries.length} sub-queries` : ""),
    ),
  };
}

/* ------------------------------------------------------------------ */
/* Node 3 — Document retrieval (hybrid search)                         */
/* ------------------------------------------------------------------ */

/**
 * The retriever is injected (hybridSearch in production, a fake in
 * tests) so the graph never depends directly on MongoDB.
 */
function makeDocumentRetrieval(retriever) {
  return async function documentRetrieval(state) {
    if (!state.needsRetrieval) {
      return {
        retrievedChunks: [],
        trace: traceEntry("documentRetrieval", "skipped (no retrieval needed)"),
      };
    }

    const queries = [state.rewrittenQuery, ...state.subQueries].filter(Boolean);
    const perQueryResults = await Promise.all(
      queries.map((query) =>
        retriever({
          userId: state.userId,
          documentIds: state.documentIds,
          query,
          topK: env.retrievalTopK,
        }),
      ),
    );

    // Merge sub-query results, keeping each chunk's best score.
    const byId = new Map();
    for (const results of perQueryResults) {
      for (const chunk of results) {
        const existing = byId.get(chunk.id);
        if (!existing || chunk.score > existing.score) byId.set(chunk.id, chunk);
      }
    }
    const retrievedChunks = [...byId.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, env.retrievalTopK);

    return {
      retrievedChunks,
      trace: traceEntry(
        "documentRetrieval",
        `${retrievedChunks.length} chunks via hybrid search ` +
          `(vector + BM25, RRF-fused) for ${queries.length} quer${queries.length === 1 ? "y" : "ies"}`,
      ),
    };
  };
}

/* ------------------------------------------------------------------ */
/* Node 4 — Context relevance checking                                 */
/* ------------------------------------------------------------------ */

function heuristicRelevance(state) {
  const queryTerms = new Set(tokenize(state.rewrittenQuery || state.question));
  if (!queryTerms.size || !state.retrievedChunks.length) {
    return { relevantChunks: [], relevanceScore: 0, relevanceReason: "no chunks retrieved" };
  }

  // Coverage = fraction of query terms present in the chunk. A chunk
  // covering at least a third of the query terms (or the single best
  // chunk, if it covers anything) is treated as usable context.
  const scored = state.retrievedChunks.map((chunk) => {
    const chunkTerms = new Set(tokenize(chunk.text));
    const covered = [...queryTerms].filter((term) => chunkTerms.has(term)).length;
    return { chunk, covered, coverage: covered / queryTerms.size };
  });
  // A single shared word ("budget") must not make a chunk relevant:
  // require at least two query terms (or all of them for very short
  // queries) and ~30% coverage. Otherwise the graph retries with a
  // rewritten query and finally abstains, as it should.
  const minCovered = Math.min(2, queryTerms.size);
  const relevantChunks = scored
    .filter((entry) => entry.covered >= minCovered && entry.coverage >= 0.3)
    .map((entry) => entry.chunk);
  const best = Math.max(...scored.map((entry) => entry.coverage));

  return {
    relevantChunks,
    relevanceScore: Number(best.toFixed(3)),
    relevanceReason: relevantChunks.length
      ? `${relevantChunks.length} chunk(s) cover the query terms`
      : "retrieved chunks do not cover the query terms",
  };
}

async function contextRelevanceChecking(state) {
  if (!state.needsRetrieval) {
    return {
      relevantChunks: [],
      relevanceScore: 1,
      relevanceReason: "no retrieval needed",
      trace: traceEntry("contextRelevanceChecking", "skipped (chitchat)"),
    };
  }

  let result = null;
  if (state.retrievedChunks.length) {
    const llmResult = await invokeJson(
      "You are a strict relevance judge.",
      await relevancePrompt.format({
        question: state.standaloneQuestion || state.question,
        context: state.retrievedChunks
          .map((chunk, index) => `[${index}] ${excerpt(chunk.text, 500)}`)
          .join("\n\n"),
      }),
    ).catch(() => null);

    if (llmResult && Array.isArray(llmResult.relevantIndexes)) {
      result = {
        relevantChunks: llmResult.relevantIndexes
          .filter((index) => state.retrievedChunks[index])
          .map((index) => state.retrievedChunks[index]),
        relevanceScore: Math.min(1, Math.max(0, Number(llmResult.score) || 0)),
        relevanceReason: llmResult.reason || "",
      };
    }
  }
  result ??= heuristicRelevance(state);

  const needsRetry =
    result.relevantChunks.length === 0 && state.rewriteRetries < env.maxRewriteRetries;

  return {
    ...result,
    // Increment here so the conditional edge can simply route back
    // to queryRewriting while retries remain (see graph.js).
    rewriteRetries: needsRetry ? state.rewriteRetries + 1 : state.rewriteRetries,
    trace: traceEntry(
      "contextRelevanceChecking",
      `score=${result.relevanceScore}, relevant=${result.relevantChunks.length}` +
        `${needsRetry ? " -> rewriting query and retrying" : ""} (${result.relevanceReason})`,
    ),
  };
}

/* ------------------------------------------------------------------ */
/* Node 5 — Answer generation                                          */
/* ------------------------------------------------------------------ */

const ABSTAIN_ANSWER = "I could not find that in your documents.";

/**
 * Zero-key fallback: extractive answering. Sentences from the
 * relevant chunks that contain query terms are quoted back with
 * citations. It cannot hallucinate — every sentence is verbatim
 * source text — at the cost of fluency.
 */
function extractiveAnswer(state) {
  const queryTerms = new Set(tokenize(state.rewrittenQuery || state.question));
  const picked = [];

  state.relevantChunks.forEach((chunk, chunkPosition) => {
    const sentences = chunk.text.match(/[^.!?\n]+[.!?]+/g) || [chunk.text];
    for (const sentence of sentences) {
      const terms = new Set(tokenize(sentence));
      const overlap = [...queryTerms].filter((term) => terms.has(term)).length;
      // At least two query terms, so one shared word can't drag an
      // unrelated sentence into the answer.
      if (overlap >= Math.min(2, queryTerms.size)) {
        picked.push({ sentence: sentence.trim(), citation: chunkPosition + 1, overlap });
      }
    }
  });

  picked.sort((a, b) => b.overlap - a.overlap);
  const chosen = picked.slice(0, 4);
  if (!chosen.length) return ABSTAIN_ANSWER;
  return chosen.map((item) => `${item.sentence} [${item.citation}]`).join(" ");
}

async function answerGeneration(state) {
  const attempts = state.generationAttempts + 1;

  if (!state.needsRetrieval) {
    return {
      answer:
        "Hi! Upload a document (PDF, DOCX, TXT or an image — scanned pages are OCR'd) " +
        "and ask me anything about it. Answers come only from your documents, with citations.",
      citations: [],
      generationAttempts: attempts,
      trace: traceEntry("answerGeneration", "chitchat reply (no retrieval)"),
    };
  }

  if (!state.relevantChunks.length) {
    // Abstaining is a feature: a confident wrong answer is worse
    // than an honest "not in your documents".
    return {
      answer: ABSTAIN_ANSWER,
      citations: [],
      generationAttempts: attempts,
      trace: traceEntry("answerGeneration", "abstained (no relevant context)"),
    };
  }

  // If validation rejected the previous attempt, tell the model why.
  const feedback =
    state.validation && !state.validation.grounded && state.validation.issues?.length
      ? `Your previous answer had unsupported claims: ${state.validation.issues.join("; ")}. ` +
        "Rewrite using only claims present in the context."
      : "";

  const llmAnswer = await invokeText(
    "You are a grounded document QA assistant.",
    await answerPrompt.format({
      context: formatContext(state.relevantChunks),
      question: state.standaloneQuestion || state.question,
      feedback,
    }),
  ).catch(() => null);

  const answer = llmAnswer || extractiveAnswer(state);
  const citations = state.relevantChunks.map((chunk, index) => ({
    index: index + 1,
    documentId: chunk.documentId,
    fileName: chunk.fileName,
    chunkIndex: chunk.chunkIndex,
    page: chunk.page ?? null,
    excerpt: excerpt(chunk.text),
    score: chunk.score,
  }));

  return {
    answer,
    citations: answer === ABSTAIN_ANSWER ? [] : citations,
    generationAttempts: attempts,
    trace: traceEntry(
      "answerGeneration",
      `${llmAnswer ? "LLM" : "extractive"} answer from ${state.relevantChunks.length} chunk(s), attempt ${attempts}`,
    ),
  };
}

/* ------------------------------------------------------------------ */
/* Node 6 — Answer validation                                          */
/* ------------------------------------------------------------------ */

function heuristicValidation(state) {
  if (!state.needsRetrieval || state.answer === ABSTAIN_ANSWER) {
    return { grounded: true, score: 1, issues: [] };
  }

  const issues = [];
  const contextText = state.relevantChunks.map((chunk) => chunk.text).join("\n");

  // Every factual answer must carry at least one citation marker.
  if (!/\[\d+\]/.test(state.answer)) issues.push("answer has no citations");

  // Numbers are the highest-risk hallucination (prices, dates, IDs):
  // any number in the answer must appear verbatim in the context.
  // Citation markers like [1] are references, not factual numbers.
  const answerNumbers = [
    ...new Set(state.answer.replace(/\[\d+\]/g, "").match(/\d[\d,.]*/g) || []),
  ];
  for (const number of answerNumbers) {
    if (!contextText.includes(number)) {
      issues.push(`number "${number}" is not present in the retrieved context`);
    }
  }

  // Rough coverage check: most content words of the answer should
  // come from the context vocabulary.
  const contextTerms = new Set(tokenize(contextText));
  const answerTerms = tokenize(state.answer.replace(/\[\d+\]/g, ""));
  const covered = answerTerms.filter((term) => contextTerms.has(term)).length;
  const coverage = answerTerms.length ? covered / answerTerms.length : 1;
  if (coverage < 0.5) issues.push("much of the answer's wording is absent from the context");

  return {
    grounded: issues.length === 0,
    score: Number(Math.min(1, coverage).toFixed(3)),
    issues,
  };
}

async function answerValidation(state) {
  let validation = null;
  if (state.needsRetrieval && state.answer !== ABSTAIN_ANSWER && state.relevantChunks.length) {
    const llmResult = await invokeJson(
      "You are a strict grounding verifier.",
      await validationPrompt.format({
        question: state.standaloneQuestion || state.question,
        context: formatContext(state.relevantChunks),
        answer: state.answer,
      }),
    ).catch(() => null);
    if (llmResult && typeof llmResult.grounded === "boolean") {
      validation = {
        grounded: llmResult.grounded,
        score: Math.min(1, Math.max(0, Number(llmResult.score) || 0)),
        issues: Array.isArray(llmResult.issues) ? llmResult.issues : [],
      };
    }
  }
  validation ??= heuristicValidation(state);

  return {
    validation,
    trace: traceEntry(
      "answerValidation",
      `grounded=${validation.grounded}, score=${validation.score}` +
        (validation.issues.length ? `, issues: ${validation.issues.join("; ")}` : ""),
    ),
  };
}

/**
 * Build the node set with an injected retriever.
 * Node names match the six pipeline stages exactly, so the trace and
 * the graph diagram in the README use the same vocabulary.
 */
export function createNodes({ retriever }) {
  return {
    queryUnderstanding,
    queryRewriting,
    documentRetrieval: makeDocumentRetrieval(retriever),
    contextRelevanceChecking,
    answerGeneration,
    answerValidation,
  };
}
