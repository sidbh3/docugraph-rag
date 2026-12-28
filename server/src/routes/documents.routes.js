/**
 * Document routes: upload (with OCR-aware ingestion), list, delete.
 *
 * Upload responds as soon as the Document record exists; ingestion
 * (extraction -> chunking -> embedding) runs in the background and
 * the client polls the list until status becomes READY or FAILED.
 * Files are held in memory only — the extracted chunks are the
 * durable artefact, the original binary is not stored.
 */
import { Router } from "express";
import multer from "multer";
import { Document } from "../models/Document.js";
import { Chunk } from "../models/Chunk.js";
import { requireAuth } from "../middleware/auth.js";
import { asyncHandler, httpError } from "../middleware/error.js";
import { ingestDocument } from "../services/ingestion.js";
import { isSupportedFile, SUPPORTED_EXTENSIONS } from "../services/extraction.js";
import { env } from "../config/env.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.maxUploadBytes, files: 1 },
  fileFilter: (req, file, callback) => {
    if (isSupportedFile(file.originalname)) return callback(null, true);
    return callback(
      httpError(400, `Unsupported file type. Supported: ${SUPPORTED_EXTENSIONS.join(", ")}`),
    );
  },
});

function toPublicDocument(document) {
  return {
    id: document._id.toString(),
    fileName: document.fileName,
    mimeType: document.mimeType,
    sizeBytes: document.sizeBytes,
    status: document.status,
    extractionMethod: document.extractionMethod,
    pageCount: document.pageCount,
    chunkCount: document.chunkCount,
    charCount: document.charCount,
    error: document.error,
    createdAt: document.createdAt,
  };
}

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

documentsRouter.post(
  "/",
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (!req.file) throw httpError(400, "Attach a file in the `file` field.");

    const document = await Document.create({
      userId: req.userId,
      fileName: req.file.originalname,
      mimeType: req.file.mimetype,
      sizeBytes: req.file.size,
    });

    // Fire-and-forget ingestion; failures are recorded on the
    // document itself, so there is nothing to await here.
    ingestDocument(document._id, req.file.buffer, req.file.originalname);

    res.status(202).json({ document: toPublicDocument(document) });
  }),
);

documentsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const documents = await Document.find({ userId: req.userId })
      .sort({ createdAt: -1 })
      .lean();
    res.json({ documents: documents.map((doc) => toPublicDocument({ ...doc, _id: doc._id })) });
  }),
);

documentsRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const document = await Document.findOne({ _id: req.params.id, userId: req.userId });
    if (!document) throw httpError(404, "Document not found.");
    // Chunks first, then the record, so no orphan vectors remain
    // retrievable after deletion.
    await Chunk.deleteMany({ documentId: document._id });
    await document.deleteOne();
    res.json({ deleted: true });
  }),
);
