/**
 * Express application factory.
 *
 * Kept separate from index.js (which connects to MongoDB and starts
 * listening) so tests can mount the app without a live database.
 */
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import mongoose from "mongoose";
import { env, hasLlm } from "./config/env.js";
import { authRouter } from "./routes/auth.routes.js";
import { documentsRouter } from "./routes/documents.routes.js";
import { chatRouter } from "./routes/chat.routes.js";
import { errorHandler, notFound } from "./middleware/error.js";
import { activeEmbeddingModel } from "./services/embeddings.js";

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(cors({ origin: env.clientUrl, credentials: true }));
  app.use(express.json({ limit: "1mb" }));

  // Chat + upload are the expensive endpoints (LLM/OCR), so they get
  // a tighter per-IP budget than the rest of the API.
  const expensiveLimiter = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.get("/api/health", (req, res) => {
    res.json({
      status: "ok",
      database: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
      llmMode: hasLlm() ? `langchain:${env.openAiModel}` : "zero-key-demo (extractive)",
      embeddingModel: activeEmbeddingModel(),
      hybridSearch: env.atlasVectorIndex ? "atlas-vector+text" : "local-cosine+bm25",
    });
  });

  app.use("/api/auth", authRouter);
  app.use("/api/documents", expensiveLimiter, documentsRouter);
  app.use("/api/chat", expensiveLimiter, chatRouter);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
