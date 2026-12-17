import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import test from "node:test";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
} from "pdf-lib";
import { writeAnnotatedPdf } from "../src/pdfdocumenteditor/pdfWriter";
import { runPdfWorkerJob } from "../src/pdfdocumenteditor/pdfWriterJob";
import { underlineHighlightsForPrint } from "../src/pdfdocumenteditor/printHighlights";
import type { PdfAnnotation } from "../src/pdfdocumenteditor/types";

// A pale highlight fill is lost on a black-and-white printer; the printed copy gets a dark underline in the highlight's own colour.

function highlight(id: string, color: [number, number, number]): PdfAnnotation {
  return {
    id,
    kind: "textHighlight",
    pageIndex: 0,
    color,
    opacity: 0.4,
    comment: "",
    rects: [{ x1: 20, y1: 100, x2: 160, y2: 112 }],
    quadPoints: [[20, 112, 160, 112, 20, 100, 160, 100]],
  };
}

async function pdfWith(annotations: PdfAnnotation[]) {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  return (await writeAnnotatedPdf(await doc.save(), annotations)).bytes;
}

async function annotationsOf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const annots = doc.getPage(0).node.lookup(PDFName.of("Annots"), PDFArray);
  return {
    doc,
    annotations: annots
      .asArray()
      .map((entry) => doc.context.lookup(entry as PDFRef, PDFDict)),
  };
}

function appearanceText(doc: PDFDocument, annotation: PDFDict) {
  const ap = annotation.lookup(PDFName.of("AP"), PDFDict);
  const stream = doc.context.lookup(ap.get(PDFName.of("N"))) as PDFRawStream;
  const filter = stream.dict.get(PDFName.of("Filter"));
  const contents = stream.getContents();
  return {
    stream,
    text: Buffer.from(filter ? inflateSync(contents) : contents).toString(
      "latin1",
    ),
  };
}

test("a printed highlight keeps its fill and gains a dark underline in its own colour", async () => {
  const printed = await underlineHighlightsForPrint(
    await pdfWith([highlight("h1", [1, 0.9, 0.2])]),
  );
  assert.equal(printed.underlined, 1);

  const { doc, annotations } = await annotationsOf(printed.bytes);
  const [annotation] = annotations;
  const { stream, text } = appearanceText(doc, annotation);
  // The fill, multiplied over the text at the highlight's own opacity.
  assert.match(
    text,
    /\/Fill gs\n1 0\.9 0\.2 rg\n20 112 m 160 112 l 160 100 l 20 100 l h f/,
  );
  // The underline: a third of yellow, just inside the lower edge.
  assert.match(text, /\/Line gs\n0\.35 0\.315 0\.07 RG/);
  assert.match(text, /1\.08 w 20 100\.54 m 160 100\.54 l S/);
  // The opacity moved into the fill, so the line prints solid.
  assert.equal(
    (annotation.lookup(PDFName.of("CA"), PDFNumber) as PDFNumber).asNumber(),
    1,
  );
  const fill = stream.dict
    .lookup(PDFName.of("Resources"), PDFDict)
    .lookup(PDFName.of("ExtGState"), PDFDict)
    .lookup(PDFName.of("Fill"), PDFDict);
  assert.equal(fill.lookup(PDFName.of("ca"), PDFNumber).asNumber(), 0.4);
  assert.equal(fill.get(PDFName.of("BM")), PDFName.of("Multiply"));
  // The form's box is the annotation's rect, so it is drawn where it was, unscaled.
  assert.deepEqual(
    stream.dict.lookup(PDFName.of("BBox"), PDFArray).asArray().map(String),
    annotation.lookup(PDFName.of("Rect"), PDFArray).asArray().map(String),
  );
});

test("a quad written bottom edge first is still underlined at the bottom", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const annotation = doc.context.obj({
    Type: "Annot",
    Subtype: "Highlight",
    F: 4,
    C: [0.5],
    Rect: [10, 50, 90, 70],
    QuadPoints: [10, 50, 90, 50, 10, 70, 90, 70],
  });
  page.node.set(
    PDFName.of("Annots"),
    doc.context.obj([doc.context.register(annotation)]),
  );
  const printed = await underlineHighlightsForPrint(await doc.save());
  const reread = await annotationsOf(printed.bytes);
  const { text } = appearanceText(reread.doc, reread.annotations[0]);
  assert.match(text, /0\.5 0\.5 0\.5 rg/);
  assert.match(text, /1\.8 w 10 50\.9 m 90 50\.9 l S/);
});

test("hidden, unprinted and malformed highlights are left as they are, and a file with none comes back unchanged", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const quad = [10, 70, 90, 70, 10, 50, 90, 50];
  const entries = [
    { F: 6, QuadPoints: quad },
    { F: 0, QuadPoints: quad },
    { F: 4, QuadPoints: quad.slice(0, 6) },
    { F: 4, QuadPoints: [...quad.slice(0, 7), "x"] },
  ].map((fields) =>
    doc.context.register(
      doc.context.obj({
        Type: "Annot",
        Subtype: "Highlight",
        Rect: [10, 50, 90, 70],
        ...fields,
      }),
    ),
  );
  page.node.set(PDFName.of("Annots"), doc.context.obj(entries));
  const bytes = await doc.save();
  const printed = await underlineHighlightsForPrint(bytes);
  assert.equal(printed.underlined, 0);
  assert.equal(printed.bytes, bytes);

  const plain = await pdfWith([]);
  assert.equal((await underlineHighlightsForPrint(plain)).bytes, plain);
});

test("the print pass runs as a worker job, on a structured clone as it crosses", async () => {
  const bytes = await pdfWith([highlight("h1", [0.4, 0.8, 1])]);
  const result = structuredClone(
    await runPdfWorkerJob(structuredClone({ type: "print-highlights", bytes })),
  );
  assert.ok(result.ok);
  assert.equal(result.underlined, 1);

  const failed = await runPdfWorkerJob({
    type: "print-highlights",
    bytes: new Uint8Array([1, 2, 3]),
  });
  assert.equal(failed.ok, false);
});

test("a highlight listing more lines than a page holds is left alone, without throwing", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const quads = Array.from({ length: 50_000 }, () => [
    10, 70, 90, 70, 10, 50, 90, 50,
  ]).flat();
  const annotation = doc.context.obj({
    Type: "Annot",
    Subtype: "Highlight",
    F: 4,
    Rect: [10, 50, 90, 70],
    QuadPoints: quads,
  });
  page.node.set(
    PDFName.of("Annots"),
    doc.context.obj([doc.context.register(annotation)]),
  );
  const printed = await underlineHighlightsForPrint(await doc.save());
  assert.equal(printed.underlined, 0);
});

test("coordinates far off the page are held to PDF's limit and never written with an exponent", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const annotation = doc.context.obj({
    Type: "Annot",
    Subtype: "Highlight",
    F: 4,
    C: [1e-9, 0.5, 1],
    Rect: [10, 50, 90, 70],
    QuadPoints: [-1e30, 70, 1e30, 70, 1e-9, 50, 1e30, 50],
  });
  page.node.set(
    PDFName.of("Annots"),
    doc.context.obj([doc.context.register(annotation)]),
  );
  const printed = await underlineHighlightsForPrint(await doc.save());
  assert.equal(printed.underlined, 1);
  const reread = await annotationsOf(printed.bytes);
  const { text } = appearanceText(reread.doc, reread.annotations[0]);
  assert.doesNotMatch(text, /\de[+-]?\d/i);
  assert.match(text, /-14400 70 m 14400 70 l/);
  assert.match(text, /\n0 0\.5 1 rg/);
});
