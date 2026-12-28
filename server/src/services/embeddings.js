/**
 * Embedding providers.
 *
 * Production path: LangChain `OpenAIEmbeddings`
 * (text-embedding-3-small, 1536 dims) — real semantic vectors.
 *
 * Zero-key fallback: a local feature-hashing embedding (384 dims).
 * Tokens and character trigrams are hashed into a fixed-size vector
 * with TF weighting, then L2-normalised. It captures lexical overlap
 * (including partial word matches via trigrams) but NOT true synonym
 * semantics — that is exactly why retrieval is hybrid: BM25 covers
 * exact terms while the vector leg covers fuzzy overlap, and swapping
 * in OpenAI embeddings upgrades the semantic leg with no code change.
 */
import { OpenAIEmbeddings } from "@langchain/openai";
import { env, hasLlm } from "../config/env.js";
import { tokenize } from "../utils/text.js";

export const LOCAL_EMBEDDING_MODEL = "local-hash-384";
const LOCAL_DIMENSIONS = 384;

/** Stable string hash (FNV-1a) so vectors are identical across restarts. */
function hashFeature(feature) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < feature.length; i += 1) {
    hash ^= feature.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Embed one text locally. Signed hashing (the sign bit comes from the
 * hash) keeps collisions from systematically inflating similarity.
 */
export function localEmbed(text) {
  const vector = new Array(LOCAL_DIMENSIONS).fill(0);
  const addFeature = (feature, weight) => {
    const hash = hashFeature(feature);
    const index = hash % LOCAL_DIMENSIONS;
    const sign = hash & 0x80000000 ? -1 : 1;
    vector[index] += sign * weight;
  };

  for (const token of tokenize(text)) {
    // Sub-linear TF: repeated terms help, but with diminishing returns.
    addFeature(token, 1);
    // Character trigrams give fuzzy matching ("retrieval" ~ "retrieve").
    const padded = `#${token}#`;
    for (let i = 0; i + 3 <= padded.length; i += 1) {
      addFeature(padded.slice(i, i + 3), 0.35);
    }
  }

  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm ? vector.map((value) => value / norm) : vector;
}

let openAiEmbeddings = null;
function getOpenAiEmbeddings() {
  if (!openAiEmbeddings) {
    openAiEmbeddings = new OpenAIEmbeddings({
      apiKey: env.openAiApiKey,
      model: env.embeddingModel,
      ...(env.openAiBaseUrl ? { configuration: { baseURL: env.openAiBaseUrl } } : {}),
    });
  }
  return openAiEmbeddings;
}

/** Name of the active embedding model — stored on every chunk. */
export function activeEmbeddingModel() {
  return hasLlm() ? env.embeddingModel : LOCAL_EMBEDDING_MODEL;
}

/** Embed a batch of texts with the active provider. */
export async function embedTexts(texts) {
  if (!texts.length) return [];
  if (hasLlm()) return getOpenAiEmbeddings().embedDocuments(texts);
  return texts.map(localEmbed);
}

/** Embed a single search query with the active provider. */
export async function embedQuery(text) {
  if (hasLlm()) return getOpenAiEmbeddings().embedQuery(text);
  return localEmbed(text);
}
