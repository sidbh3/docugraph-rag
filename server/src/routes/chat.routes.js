/**
 * Chat routes: ask a question (runs the LangGraph pipeline), list
 * threads, read a thread, delete a thread.
 *
 * The response includes the answer, citations, validation result and
 * the full node trace, so the UI can show *how* the answer was
 * produced — not just the answer itself.
 */
import { Router } from "express";
import { z } from "zod";
import { Chat } from "../models/Chat.js";
import { Document, DocumentStatus } from "../models/Document.js";
import { requireAuth } from "../middleware/auth.js";
import { asyncHandler, httpError } from "../middleware/error.js";
import { runRag } from "../rag/graph.js";

const askSchema = z.object({
  question: z.string().trim().min(1).max(2000),
  chatId: z.string().optional(),
  // Optional scope: only search these documents. Empty = all READY.
  documentIds: z.array(z.string()).max(50).optional(),
});

export const chatRouter = Router();
chatRouter.use(requireAuth);

chatRouter.post(
  "/ask",
  asyncHandler(async (req, res) => {
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) throw httpError(400, "A question (1-2000 characters) is required.");
    const { question, chatId, documentIds = [] } = parsed.data;

    // Resolve the thread (create on first question) and verify the
    // requested documents really belong to this user and are READY.
    let chat = chatId ? await Chat.findOne({ _id: chatId, userId: req.userId }) : null;
    if (chatId && !chat) throw httpError(404, "Chat not found.");
    chat ??= new Chat({
      userId: req.userId,
      title: question.slice(0, 60),
      documentIds,
    });

    const scopeFilter = { userId: req.userId, status: DocumentStatus.READY };
    if (documentIds.length) scopeFilter._id = { $in: documentIds };
    const readyDocuments = await Document.find(scopeFilter).select("_id").lean();
    const scopedDocumentIds = readyDocuments.map((doc) => doc._id.toString());
    if (!scopedDocumentIds.length) {
      throw httpError(400, "Upload a document first — no READY documents to search.");
    }

    const history = chat.messages.map((m) => ({ role: m.role, content: m.content }));

    // The whole six-node graph runs here.
    const result = await runRag({
      question,
      userId: req.userId,
      documentIds: scopedDocumentIds,
      history,
    });

    chat.messages.push({ role: "user", content: question });
    chat.messages.push({
      role: "assistant",
      content: result.answer,
      citations: result.citations,
      trace: result.trace,
      validation: result.validation,
    });
    await chat.save();

    res.json({
      chatId: chat._id.toString(),
      answer: result.answer,
      citations: result.citations,
      validation: result.validation,
      relevance: { score: result.relevanceScore, reason: result.relevanceReason },
      intent: result.intent,
      rewrittenQuery: result.rewrittenQuery,
      trace: result.trace,
    });
  }),
);

chatRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const chats = await Chat.find({ userId: req.userId })
      .sort({ updatedAt: -1 })
      .select("title documentIds createdAt updatedAt")
      .lean();
    res.json({
      chats: chats.map((chat) => ({
        id: chat._id.toString(),
        title: chat.title,
        documentIds: chat.documentIds.map(String),
        updatedAt: chat.updatedAt,
      })),
    });
  }),
);

chatRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const chat = await Chat.findOne({ _id: req.params.id, userId: req.userId }).lean();
    if (!chat) throw httpError(404, "Chat not found.");
    res.json({
      chat: {
        id: chat._id.toString(),
        title: chat.title,
        documentIds: chat.documentIds.map(String),
        messages: chat.messages,
      },
    });
  }),
);

chatRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const deleted = await Chat.findOneAndDelete({ _id: req.params.id, userId: req.userId });
    if (!deleted) throw httpError(404, "Chat not found.");
    res.json({ deleted: true });
  }),
);
