/**
 * Centralised environment configuration.
 *
 * Every module reads settings from here instead of touching
 * `process.env` directly. That keeps defaults in one place and makes
 * it obvious which knobs exist (see `.env.example` at the repo root).
 */
import dotenv from "dotenv";

// Load server/.env when the process is started from the server folder,
// and also honour a root-level .env when started from the repo root.
dotenv.config({ quiet: true });
dotenv.config({ path: "../.env", quiet: true });

const toInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const env = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: toInt(process.env.PORT, 5000),
  clientUrl: process.env.CLIENT_URL || "http://localhost:5173",

  mongoUri: process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/docugraph",

  jwtSecret: process.env.JWT_SECRET || "dev-only-secret-change-me",
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",

  // LLM / embeddings are optional: without a key the app runs in a
  // zero-key demo mode (extractive answers + local embeddings) so the
  // full pipeline can be tried and tested without spending anything.
  openAiApiKey: process.env.OPENAI_API_KEY || "",
  openAiModel: process.env.OPENAI_MODEL || "gpt-4o-mini",
  embeddingModel: process.env.EMBEDDING_MODEL || "text-embedding-3-small",
  // Allows any OpenAI-compatible endpoint (Groq, DeepSeek, vLLM, ...).
  openAiBaseUrl: process.env.OPENAI_BASE_URL || "",

  // When set, hybrid search uses MongoDB Atlas `$vectorSearch`
  // (see docs/atlas-indexes.md); otherwise it falls back to in-app
  // cosine similarity, which works on a plain local MongoDB.
  atlasVectorIndex: process.env.ATLAS_VECTOR_INDEX || "",

  retrievalTopK: toInt(process.env.RETRIEVAL_TOP_K, 6),
  maxRewriteRetries: toInt(process.env.MAX_REWRITE_RETRIES, 2),
  maxUploadBytes: toInt(process.env.MAX_UPLOAD_MB, 15) * 1024 * 1024,
};

/** True when a real LLM provider is configured. */
export const hasLlm = () => Boolean(env.openAiApiKey);
