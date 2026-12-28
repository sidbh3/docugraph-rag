/**
 * Text extraction for every supported upload type.
 *
 *   PDF    -> pdf-parse embedded text; if a page has (almost) no
 *             embedded text it is a scanned page, so the page is
 *             rendered to PNG and OCR'd with Tesseract.
 *   DOCX   -> mammoth (raw text, formatting discarded on purpose:
 *             chunks are for retrieval, not display)
 *   TXT/MD/CSV/JSON -> decoded as UTF-8
 *   Images -> Tesseract OCR directly
 *
 * Returns page-aware segments so chunks can carry a page number for
 * citations: { segments: [{ page, text }], method, pageCount }
 * where method is "text" | "ocr" | "mixed".
 */
import { PDFParse } from "pdf-parse";
import mammoth from "mammoth";
import { ocrImage, ocrImages } from "./ocr.js";
import { normaliseWhitespace } from "../utils/text.js";

// A born-digital page normally yields hundreds of characters. Below
// this threshold the page is treated as scanned and sent to OCR.
const MIN_TEXT_CHARS_PER_PAGE = 40;
// OCR is the slowest step in ingestion; cap pages so one huge scan
// cannot block the server indefinitely.
const MAX_OCR_PAGES = 30;

export const SUPPORTED_EXTENSIONS = [
  ".pdf",
  ".docx",
  ".txt",
  ".md",
  ".csv",
  ".json",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
];

export function isSupportedFile(fileName = "") {
  const lower = fileName.toLowerCase();
  return SUPPORTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

async function extractPdf(buffer) {
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    // pdf-parse v2 returns per-page text in `result.pages`.
    const pages = (result.pages?.length
      ? result.pages
      : [{ num: 1, text: result.text || "" }]
    ).map((page, index) => ({
      page: page.num ?? index + 1,
      text: normaliseWhitespace(page.text || ""),
    }));

    const scannedPages = pages.filter((p) => p.text.length < MIN_TEXT_CHARS_PER_PAGE);
    if (!scannedPages.length) {
      return { segments: pages, method: "text", pageCount: pages.length };
    }

    // Scanned (or partially scanned) PDF: render those pages to PNG
    // and OCR them. Text pages keep their embedded text untouched.
    const pageNumbers = scannedPages.slice(0, MAX_OCR_PAGES).map((p) => p.page);
    const screenshots = await parser.getScreenshot({
      partial: pageNumbers,
      scale: 2, // ~200 DPI: OCR accuracy drops sharply below this
      imageDataUrl: false,
      imageBuffer: true,
    });
    const imageBuffers = (screenshots.pages || []).map((page) =>
      Buffer.isBuffer(page.data) ? page.data : Buffer.from(page.data),
    );
    const ocrResults = await ocrImages(imageBuffers);

    const ocrByPage = new Map(
      pageNumbers.map((pageNumber, i) => [
        pageNumber,
        normaliseWhitespace(ocrResults[i]?.text || ""),
      ]),
    );
    const segments = pages.map((p) =>
      ocrByPage.has(p.page) ? { page: p.page, text: ocrByPage.get(p.page) } : p,
    );
    const method = scannedPages.length === pages.length ? "ocr" : "mixed";
    return { segments, method, pageCount: pages.length };
  } finally {
    await parser.destroy().catch(() => {});
  }
}

async function extractDocx(buffer) {
  const { value } = await mammoth.extractRawText({ buffer });
  return {
    segments: [{ page: null, text: normaliseWhitespace(value) }],
    method: "text",
    pageCount: null,
  };
}

async function extractImage(buffer) {
  const { text } = await ocrImage(buffer);
  return {
    segments: [{ page: 1, text: normaliseWhitespace(text) }],
    method: "ocr",
    pageCount: 1,
  };
}

function extractPlainText(buffer) {
  return {
    segments: [{ page: null, text: normaliseWhitespace(buffer.toString("utf8")) }],
    method: "text",
    pageCount: null,
  };
}

/**
 * Extract text from an uploaded file buffer.
 * Throws with a user-readable message for unsupported/empty files;
 * the ingestion service stores that message on the Document record.
 */
export async function extractText(buffer, fileName = "") {
  const lower = fileName.toLowerCase();
  let result;
  if (lower.endsWith(".pdf")) result = await extractPdf(buffer);
  else if (lower.endsWith(".docx")) result = await extractDocx(buffer);
  else if (/\.(png|jpe?g|webp)$/.test(lower)) result = await extractImage(buffer);
  else if (/\.(txt|md|csv|json)$/.test(lower)) result = extractPlainText(buffer);
  else {
    throw new Error(
      `Unsupported file type. Supported: ${SUPPORTED_EXTENSIONS.join(", ")}`,
    );
  }

  const segments = result.segments.filter((segment) => segment.text.length > 0);
  if (!segments.length) {
    throw new Error(
      "No readable text found in this file (empty file, or OCR could not read it).",
    );
  }
  return { ...result, segments };
}
