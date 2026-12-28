/**
 * An uploaded document and its ingestion state.
 *
 * Lifecycle: PROCESSING -> READY (chunks stored) or FAILED (error kept
 * on the record so the UI can show *why*, not just that it failed).
 * `extractionMethod` records whether text came from the file directly
 * or via OCR, which matters when debugging poor retrieval quality.
 */
import mongoose from "mongoose";

export const DocumentStatus = {
  PROCESSING: "PROCESSING",
  READY: "READY",
  FAILED: "FAILED",
};

const documentSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    fileName: { type: String, required: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    status: {
      type: String,
      enum: Object.values(DocumentStatus),
      default: DocumentStatus.PROCESSING,
      index: true,
    },
    // "text" = embedded/extractable text, "ocr" = Tesseract OCR,
    // "mixed" = some pages had text and some needed OCR.
    extractionMethod: { type: String, enum: ["text", "ocr", "mixed"], default: "text" },
    pageCount: { type: Number, default: null },
    chunkCount: { type: Number, default: 0 },
    charCount: { type: Number, default: 0 },
    error: { type: String, default: null },
  },
  { timestamps: true },
);

export const Document = mongoose.model("Document", documentSchema);
