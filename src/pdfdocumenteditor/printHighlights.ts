// A highlight's fill is a pale colour multiplied over the text, which a black-and-white printer turns into a grey too light to see. For printing only, each text highlight is redrawn with the same fill and a solid underline in a dark shade of its colour: on a colour printer it still reads as that highlight, and in black and white the line shows where the fill does not. The file on disk is never touched; this works on the bytes about to be printed.
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  type PDFDocument,
} from "pdf-lib";
import { loadEditablePdf, saveEditedPdf } from "./pdfPageOperations";

// The underline's share of its line's height, and its limits in points: a hairline vanishes on paper, and a heavy bar on a heading looks like a strike.
const UNDERLINE_HEIGHT_SHARE = 0.09;
const MIN_UNDERLINE_WIDTH = 0.75;
const MAX_UNDERLINE_WIDTH = 2.5;
// How much of the highlight's colour the underline keeps. A third of yellow prints as a dark grey; a third of a dark colour stays dark.
const UNDERLINE_SHADE = 0.35;
// Without a colour of its own a highlight shows as yellow in every reader.
const DEFAULT_HIGHLIGHT_COLOR: Rgb = [1, 1, 0];
// /F's Hidden and Print bits: a hidden highlight, or one not meant to print, prints nothing to underline.
const HIDDEN_FLAG = 1 << 1;
const PRINT_FLAG = 1 << 2;

// Far more lines than any page holds: a highlight listing more is left as it is rather than drawn, so a hostile file cannot make printing do unbounded work.
const MAX_QUADS_PER_HIGHLIGHT = 4096;
// PDF's own limit on a page's size, in points. Coordinates are held inside it, so every number written stays in plain decimal form, never in exponent form.
const MAX_COORDINATE = 14_400;

type Rgb = [number, number, number];
type Point = { x: number; y: number };
type Quad = [Point, Point, Point, Point];

export async function underlineHighlightsForPrint(
  bytes: Uint8Array,
): Promise<{ bytes: Uint8Array; underlined: number }> {
  const pdfDoc = await loadEditablePdf(bytes);
  const underlined = underlineHighlights(pdfDoc);
  if (underlined === 0) {
    return { bytes, underlined };
  }
  return { bytes: await saveEditedPdf(pdfDoc), underlined };
}

export function underlineHighlights(pdfDoc: PDFDocument) {
  const { context } = pdfDoc;
  let underlined = 0;
  for (const page of pdfDoc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (!annots) {
      continue;
    }
    for (let index = 0; index < annots.size(); index += 1) {
      const annotation = annots.lookupMaybe(index, PDFDict);
      if (annotation && underlineHighlight(context, annotation)) {
        underlined += 1;
      }
    }
  }
  return underlined;
}

function underlineHighlight(
  context: PDFDocument["context"],
  annotation: PDFDict,
) {
  if (
    annotation.lookupMaybe(PDFName.of("Subtype"), PDFName) !==
    PDFName.of("Highlight")
  ) {
    return false;
  }
  const flags = numberValue(annotation.lookup(PDFName.of("F"))) ?? 0;
  if (flags & HIDDEN_FLAG || !(flags & PRINT_FLAG)) {
    return false;
  }
  const quads = highlightQuads(annotation);
  if (quads.length === 0) {
    return false;
  }

  const color = highlightColor(annotation);
  const opacity = clampUnit(
    numberValue(annotation.lookup(PDFName.of("CA"))) ?? 1,
  );
  const lines = quads.map(underlineOf);
  const bounds = boundsOf([
    ...quads.flat(),
    ...lines.flatMap(({ from, to, width }) => [
      { x: from.x - width, y: from.y - width },
      { x: to.x + width, y: to.y + width },
    ]),
  ]);
  const shade = color.map((channel) => channel * UNDERLINE_SHADE) as Rgb;
  const content = [
    "q",
    "/Fill gs",
    `${color.map(pdfNumber).join(" ")} rg`,
    ...quads.map(
      ([topLeft, topRight, bottomLeft, bottomRight]) =>
        `${point(topLeft)} m ${point(topRight)} l ${point(bottomRight)} l ${point(bottomLeft)} l h f`,
    ),
    "Q",
    "q",
    "/Line gs",
    `${shade.map(pdfNumber).join(" ")} RG`,
    "0 J",
    ...lines.map(
      ({ from, to, width }) =>
        `${pdfNumber(width)} w ${point(from)} m ${point(to)} l S`,
    ),
    "Q",
  ].join("\n");

  // The box is in page space and the same as /Rect, so the form lands where it was drawn with no scaling.
  const box = [bounds.left, bounds.bottom, bounds.right, bounds.top].map(
    (value) => Number(pdfNumber(value)),
  );
  const appearance = context.register(
    context.flateStream(content, {
      Type: "XObject",
      Subtype: "Form",
      FormType: 1,
      BBox: box,
      Resources: {
        ExtGState: {
          Fill: { Type: "ExtGState", ca: opacity, CA: opacity, BM: "Multiply" },
          Line: { Type: "ExtGState", ca: 1, CA: 1, BM: "Normal" },
        },
      },
    }),
  );
  annotation.set(PDFName.of("Rect"), context.obj(box));
  annotation.set(PDFName.of("AP"), context.obj({ N: appearance }));
  // The fill's opacity now lives in the stream; left on the annotation it would fade the underline too.
  annotation.set(PDFName.of("CA"), PDFNumber.of(1));
  return true;
}

// Readers write each quad top-left, top-right, bottom-left, bottom-right, whatever the specification's drawing says; a quad given the other way up is turned so its lower edge is the underlined one.
function highlightQuads(annotation: PDFDict): Quad[] {
  const raw = annotation.lookupMaybe(PDFName.of("QuadPoints"), PDFArray);
  if (
    !raw ||
    raw.size() < 8 ||
    raw.size() % 8 !== 0 ||
    raw.size() / 8 > MAX_QUADS_PER_HIGHLIGHT
  ) {
    return [];
  }
  const values: number[] = [];
  for (let index = 0; index < raw.size(); index += 1) {
    const value = numberValue(raw.lookup(index));
    if (value === undefined) {
      return [];
    }
    values.push(Math.min(MAX_COORDINATE, Math.max(-MAX_COORDINATE, value)));
  }

  const quads: Quad[] = [];
  for (let start = 0; start < values.length; start += 8) {
    const [a, b, c, d] = [0, 2, 4, 6].map((offset) => ({
      x: values[start + offset],
      y: values[start + offset + 1],
    }));
    quads.push(a.y + b.y < c.y + d.y ? [c, d, a, b] : [a, b, c, d]);
  }
  return quads;
}

function underlineOf([topLeft, topRight, bottomLeft, bottomRight]: Quad) {
  const height =
    (distance(topLeft, bottomLeft) + distance(topRight, bottomRight)) / 2;
  const width = Math.min(
    MAX_UNDERLINE_WIDTH,
    Math.max(MIN_UNDERLINE_WIDTH, height * UNDERLINE_HEIGHT_SHARE),
  );
  // Half a line's width in from the lower edge, toward the top, so the stroke stays inside the highlight.
  const inset = height > 0 ? width / 2 / height : 0;
  return {
    from: towards(bottomLeft, topLeft, inset),
    to: towards(bottomRight, topRight, inset),
    width,
  };
}

function highlightColor(annotation: PDFDict): Rgb {
  const raw = annotation.lookupMaybe(PDFName.of("C"), PDFArray);
  const values: number[] = [];
  for (let index = 0; raw && index < raw.size(); index += 1) {
    const value = numberValue(raw.lookup(index));
    if (value === undefined) {
      return DEFAULT_HIGHLIGHT_COLOR;
    }
    values.push(clampUnit(value));
  }
  if (values.length === 1) {
    return [values[0], values[0], values[0]];
  }
  if (values.length === 3) {
    return [values[0], values[1], values[2]];
  }
  if (values.length === 4) {
    const [c, m, y, k] = values;
    return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
  }
  return DEFAULT_HIGHLIGHT_COLOR;
}

function numberValue(value: unknown) {
  if (value instanceof PDFNumber) {
    const number = value.asNumber();
    return Number.isFinite(number) ? number : undefined;
  }
  return undefined;
}

// A loop, not Math.min(...points): spreading that many arguments throws once a list is long enough.
function boundsOf(points: Point[]) {
  let left = Infinity;
  let bottom = Infinity;
  let right = -Infinity;
  let top = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x);
    bottom = Math.min(bottom, y);
    right = Math.max(right, x);
    top = Math.max(top, y);
  }
  return { left, bottom, right, top };
}

function towards(from: Point, to: Point, share: number): Point {
  return {
    x: from.x + (to.x - from.x) * share,
    y: from.y + (to.y - from.y) * share,
  };
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function clampUnit(value: number) {
  return Math.min(1, Math.max(0, value));
}

function point({ x, y }: Point) {
  return `${pdfNumber(x)} ${pdfNumber(y)}`;
}

// Fixed-point with trailing zeros dropped. Within MAX_COORDINATE and rounded to thousandths, a number never reaches the sizes toString writes with an exponent, which PDF has no syntax for; -0 is written as 0.
function pdfNumber(value: number) {
  const fixed = Math.min(MAX_COORDINATE, Math.max(-MAX_COORDINATE, value))
    .toFixed(3)
    .replace(/\.?0+$/, "");
  return fixed === "-0" ? "0" : fixed;
}
