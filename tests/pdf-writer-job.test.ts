import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import {
  PdfAnnotationIntegrityError,
  UnsupportedAnnotationTextError,
  writeAnnotatedPdf,
} from "../src/pdfdocumenteditor/pdfWriter";
import { PdfProtectionSanitizationError } from "../src/pdfdocumenteditor/pdfPageOperations";
import {
  deserializeWriteError,
  runPdfWriteJob,
  type PdfWriteJobResult,
} from "../src/pdfdocumenteditor/pdfWriterJob";
import { writeAnnotatedPdfOffThread } from "../src/pdfdocumenteditor/pdfWriterClient";
import type { PdfAnnotation } from "../src/pdfdocumenteditor/types";
import { annotationContentsByName } from "./pdfTestUtils";

async function blankPdf(pages = 1) {
  const doc = await PDFDocument.create();
  for (let index = 0; index < pages; index += 1) {
    doc.addPage([200, 200]);
  }
  return doc.save();
}

function note(id: string, text: string, pageIndex = 0): PdfAnnotation {
  return {
    id,
    kind: "stickyNote",
    pageIndex,
    rect: { x1: 20, y1: 20, x2: 40, y2: 40 },
    text,
    color: [1, 0.8, 0],
  };
}

// What actually crosses to and from the worker is a structured clone, so the job is run on one.
async function viaClone(
  ...args: Parameters<typeof runPdfWriteJob>
): Promise<PdfWriteJobResult> {
  return structuredClone(await runPdfWriteJob(structuredClone(args[0])));
}

test("the save job writes the same bytes and identities as the in-thread writer", async () => {
  const bytes = await blankPdf();
  const annotations = [note("note-1", "hello")];
  const direct = await writeAnnotatedPdf(bytes, annotations);
  const result = await viaClone({
    type: "pdf-write",
    bytes,
    annotations,
    options: {},
  });

  assert.ok(result.ok);
  assert.deepEqual(result.bytes, direct.bytes);
  assert.deepEqual([...result.sources], [...direct.sources]);
  assert.equal(await annotationContentsByName(result.bytes, "note-1"), "hello");
});

test("counts the callbacks would have reported come back with the result", async () => {
  const bytes = await blankPdf();
  const result = await viaClone({
    type: "pdf-write",
    bytes,
    annotations: [note("kept", "on page 1"), note("stale", "gone", 5)],
    options: {},
  });

  assert.ok(result.ok);
  assert.equal(result.unwritablePageIndexes, 1);
  assert.equal(result.malformedExistingAnnotations, 0);
});

test("the off-thread writer reports those counts through the same callbacks", async () => {
  const bytes = await blankPdf();
  let unwritable = 0;
  const written = await writeAnnotatedPdfOffThread(
    bytes,
    [note("kept", "on page 1"), note("stale", "gone", 5)],
    { onUnwritablePageIndex: (count) => (unwritable = count) },
  );

  assert.equal(unwritable, 1);
  assert.equal(
    await annotationContentsByName(written.bytes, "kept"),
    "on page 1",
  );
});

test("an unsupported-text failure comes back as the same error class, details included", async () => {
  const bytes = await blankPdf();
  const result = await viaClone({
    type: "pdf-write",
    bytes,
    annotations: [
      {
        id: "note-1",
        kind: "freeText",
        pageIndex: 0,
        rect: { x1: 20, y1: 20, x2: 120, y2: 40 },
        text: "smile \u{1F600}",
        fontSize: 12,
        color: [0, 0, 0],
        opacity: 1,
      },
    ],
    options: {},
  });

  assert.equal(result.ok, false);
  const error = deserializeWriteError(
    (result as Extract<PdfWriteJobResult, { ok: false }>).error,
  );
  assert.ok(error instanceof UnsupportedAnnotationTextError);
  assert.equal(error.annotationId, "note-1");
  assert.equal(error.pageIndex, 0);
});

test("the writer's other own errors keep their classes and messages across the thread", () => {
  for (const original of [
    new PdfAnnotationIntegrityError("integrity"),
    new PdfProtectionSanitizationError("protection"),
  ]) {
    const error = deserializeWriteError({
      name: original.name,
      message: original.message,
    });
    assert.equal(error.constructor, original.constructor);
    assert.equal(error.message, original.message);
  }

  const other = deserializeWriteError({ name: "TypeError", message: "boom" });
  assert.equal(other.name, "TypeError");
  assert.equal(other.message, "boom");
});
