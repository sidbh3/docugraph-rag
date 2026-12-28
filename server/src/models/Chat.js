/**
 * A chat thread: the conversation plus, for every assistant answer,
 * the citations and the LangGraph node trace that produced it.
 * Storing the trace makes each answer auditable after the fact —
 * you can see exactly how the query was rewritten and validated.
 */
import mongoose from "mongoose";

const citationSchema = new mongoose.Schema(
  {
    documentId: String,
    fileName: String,
    chunkIndex: Number,
    page: { type: Number, default: null },
    excerpt: String,
    score: Number,
  },
  { _id: false },
);

const messageSchema = new mongoose.Schema(
  {
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: { type: String, required: true },
    citations: { type: [citationSchema], default: [] },
    // Ordered LangGraph node visits, e.g.
    // [{ node: "queryUnderstanding", detail: "..." }, ...]
    trace: { type: [mongoose.Schema.Types.Mixed], default: [] },
    validation: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { timestamps: true },
);

const chatSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    title: { type: String, default: "New chat" },
    // Empty array = search across all of the user's documents.
    documentIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Document" }],
    messages: { type: [messageSchema], default: [] },
  },
  { timestamps: true },
);

export const Chat = mongoose.model("Chat", chatSchema);
