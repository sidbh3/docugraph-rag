/**
 * Extraction + chunking tests (plain-text path; OCR itself needs the
 * Tesseract language model and is exercised manually — see README).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { extractText, isSupportedFile } from "../src/services/extraction.js";
import { chunkSegments } from "../src/services/chunking.js";

test("supported file check covers documents and images", () => {
  assert.ok(isSupportedFile("report.PDF"));
  assert.ok(isSupportedFile("scan.png"));
  assert.ok(!isSupportedFile("malware.exe"));
});

test("plain text extraction returns one segment", async () => {
  const { segments, method } = await extractText(
    Buffer.from("DocuGraph turns documents into answers.\n\nHybrid search finds the right chunks."),
    "notes.txt",
  );
  assert.equal(method, "text");
  assert.match(segments[0].text, /Hybrid search/);
});

test("empty files are rejected with a readable error", async () => {
  await assert.rejects(() => extractText(Buffer.from("   "), "empty.txt"), /No readable text/);
});

test("chunking respects size, keeps page numbers, drops fragments", async () => {
  const longText = Array.from(
    { length: 40 },
    (_, i) => `Sentence ${i} explains retrieval augmented generation in detail.`,
  ).join(" ");
  const chunks = await chunkSegments([{ page: 7, text: longText }]);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.page === 7));
  assert.ok(chunks.every((chunk) => chunk.text.length <= 1000));
  assert.deepEqual(
    chunks.map((chunk) => chunk.chunkIndex),
    chunks.map((_, index) => index),
  );
});
