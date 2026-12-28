/**
 * One retrievable chunk of a document.
 *
 * The embedding vector is stored next to the text so hybrid search can
 * run both legs (vector + BM25 keyword) against a single collection.
 * On MongoDB Atlas, create a Vector Search index on `embedding` and a
 * text index on `text` — see docs/atlas-indexes.md.
 */
import mongoose from "mongoose";

const chunkSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Document",
      required: true,
      index: true,
    },
    // Denormalised for citations, so answering never needs a join.
    fileName: { type: String, required: true },
    chunkIndex: { type: Number, required: true },
    text: { type: String, required: true },
    embedding: { type: [Number], required: true },
    // Which model produced the vector. Mixing vectors from different
    // models in one search silently destroys quality, so retrieval
    // only compares chunks embedded by the active provider.
    embeddingModel: { type: String, required: true, index: true },
    page: { type: Number, default: null },
  },
  { timestamps: true },
);

// Keyword leg on Atlas / self-hosted MongoDB (`$text` search).
chunkSchema.index({ text: "text" });
// Every retrieval is scoped to one user's documents.
chunkSchema.index({ userId: 1, documentId: 1, chunkIndex: 1 });

export const Chunk = mongoose.model("Chunk", chunkSchema);
