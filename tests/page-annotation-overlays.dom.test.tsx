import assert from "node:assert/strict";
import { test } from "node:test";
import { fireEvent, render } from "@testing-library/react";
import { AnnotationShape } from "../src/pdfdocumenteditor/components/PageAnnotationOverlays";
import type {
  PageViewport,
  PdfAnnotation,
  Tool,
} from "../src/pdfdocumenteditor/types";

// Both the overlay's jobs fail silently: drawing each annotation over the pixels of its page (PDF space is bottom-up and in points, the SVG top-down and in CSS pixels), and deciding whether a pointer-down belongs to the annotation or to the page underneath.

const PAGE_HEIGHT_PT = 792;

function viewportAtZoom(zoom: number) {
  return {
    width: 612 * zoom,
    height: PAGE_HEIGHT_PT * zoom,
    scale: zoom,
    rotation: 0,
    convertToViewportPoint: (x: number, y: number) => [
      x * zoom,
      (PAGE_HEIGHT_PT - y) * zoom,
    ],
  } as unknown as PageViewport;
}

const viewport = viewportAtZoom(1);

// A 60x60pt note whose lower-left corner is 100pt in and 600pt up the page, so its top edge is 792 - 660 = 132 CSS px down from the top of the page.
const note = {
  id: "note-1",
  kind: "stickyNote",
  pageIndex: 0,
  rect: { x1: 100, y1: 600, x2: 160, y2: 660 },
  text: "",
  color: [1, 0.9, 0.3],
} as PdfAnnotation;

const highlight = {
  id: "highlight-1",
  kind: "textHighlight",
  pageIndex: 0,
  rects: [{ x1: 100, y1: 600, x2: 200, y2: 612 }],
  quadPoints: [],
  color: [1, 0.9, 0.3],
  opacity: 0.4,
  comment: "",
} as PdfAnnotation;

const stamp = {
  id: "stamp-1",
  kind: "imageStamp",
  pageIndex: 0,
  rect: { x1: 100, y1: 600, x2: 160, y2: 660 },
  imageData: "AAAA",
  mimeType: "image/png",
  widthPx: 60,
  heightPx: 60,
} as PdfAnnotation;

type Calls = {
  hovers: boolean[];
  page: string[];
  selects: string[];
  drags: string[];
};

type Options = {
  focused?: boolean;
  partOfSelection?: boolean;
  readOnly?: boolean;
  selected?: boolean;
  showPopover?: boolean;
  tool?: Tool;
  viewport?: PageViewport;
};

function renderShape(annotation: PdfAnnotation, options: Options = {}) {
  const calls: Calls = { hovers: [], page: [], selects: [], drags: [] };
  const { container } = render(
    <svg onPointerDown={() => calls.page.push("pointerdown")}>
      <AnnotationShape
        annotation={annotation}
        focused={options.focused ?? false}
        onBeginEdit={() => undefined}
        onBeginFreeTextResizeHandleDrag={() => undefined}
        onBeginHighlightHandleDrag={() => undefined}
        onBeginMoveDrag={(_event, id) => calls.drags.push(id)}
        onFocusEnd={() => undefined}
        onHoverChange={(hovered) => calls.hovers.push(hovered)}
        onSelect={(id) => calls.selects.push(id)}
        onUpdate={() => undefined}
        partOfSelection={options.partOfSelection ?? options.selected ?? false}
        readOnly={options.readOnly ?? false}
        scale={options.viewport ? 2 : 1}
        selected={options.selected ?? false}
        showPopover={options.showPopover ?? false}
        tool={options.tool ?? "select"}
        viewport={options.viewport ?? viewport}
      />
    </svg>,
  );

  const shape = container.querySelector("svg > g");
  assert.ok(shape, "the annotation should render a group");
  return { calls, container, shape };
}

function pressOn(shape: Element, init: Record<string, number> = {}) {
  return fireEvent.pointerDown(shape, { button: 0, buttons: 1, ...init });
}

test("an annotation is drawn where the page shows it, not at its PDF coordinates", () => {
  const { shape } = renderShape(note);

  // PDF y counts up from the bottom; the SVG counts down from the top.
  assert.equal(shape.getAttribute("transform"), "translate(100 132)");
  const body = shape.querySelector("rect");
  assert.equal(body?.getAttribute("width"), "60");
  assert.equal(body?.getAttribute("height"), "60");
});

test("a note with more lines than a call takes arguments still opens", () => {
  const { container } = renderShape(
    { ...note, text: "line\n".repeat(200_000) } as PdfAnnotation,
    { showPopover: true },
  );

  assert.ok(container.querySelector("foreignObject"));
});

test("zooming redraws the annotation at the zoomed position and size", () => {
  const { shape } = renderShape(note, { viewport: viewportAtZoom(2) });

  assert.equal(shape.getAttribute("transform"), "translate(200 264)");
  const body = shape.querySelector("rect");
  assert.equal(body?.getAttribute("width"), "120");
  assert.equal(body?.getAttribute("height"), "120");
});

test("an image stamp spins about its own centre, not the page origin", () => {
  const { shape } = renderShape({ ...stamp, rotation: 90 } as PdfAnnotation);
  const turned = shape.querySelector("g > g");
  const frame = shape.querySelector("svg");

  // Centre of the 60x60 box at (100, 132): rotating about anything else would fling the stamp off its own footprint.
  assert.equal(
    turned?.getAttribute("transform"),
    "translate(130 162) rotate(90) translate(-30 -30)",
  );
  assert.equal(frame?.getAttribute("width"), "60");
  assert.equal(frame?.getAttribute("height"), "60");
});

test("a cropped image shows only the part its crop leaves, from the whole image", () => {
  const { shape } = renderShape({
    ...stamp,
    crop: { left: 0.25, top: 0.5, right: 0, bottom: 0 },
  } as PdfAnnotation);
  const frame = shape.querySelector("svg");
  const image = frame?.querySelector("image");

  // The nested <svg> clips to its box; its viewBox picks out the visible part, in units of the whole image.
  assert.equal(frame?.getAttribute("viewBox"), "0.25 0.5 0.75 0.5");
  assert.equal(image?.getAttribute("width"), "1");
  assert.equal(image?.getAttribute("height"), "1");
  assert.equal(image?.getAttribute("preserveAspectRatio"), "none");
});

test("a text highlight's hit target is invisible but still catches the pointer", () => {
  const { shape } = renderShape(highlight);
  const hitTarget = shape.querySelector<SVGRectElement>("rect");

  assert.ok(hitTarget);
  assert.equal(hitTarget.style.opacity, "0");
  assert.equal(hitTarget.style.pointerEvents, "all");
  assert.equal(hitTarget.getAttribute("x"), "100");
  assert.equal(hitTarget.getAttribute("y"), "180");
  assert.equal(hitTarget.getAttribute("width"), "100");
  assert.equal(hitTarget.getAttribute("height"), "12");
});

test("a selected text highlight grows handles at the ends of the run", () => {
  const { shape } = renderShape(highlight, { selected: true });
  const handles = [...shape.querySelectorAll(".highlight-handle")];

  assert.equal(handles.length, 2);
  // Vertically centred on the run (792 - 606), at its first and last edge.
  assert.deepEqual(
    handles.map((handle) => [
      handle.getAttribute("cx"),
      handle.getAttribute("cy"),
    ]),
    [
      ["100", "186"],
      ["200", "186"],
    ],
  );
});

test("an unselected annotation does not show its handles", () => {
  const { shape } = renderShape(highlight);
  assert.equal(shape.querySelectorAll(".highlight-handle").length, 0);
});

test("pressing an annotation with the select tool selects it and starts a drag", () => {
  const { calls, shape } = renderShape(note, { tool: "select" });

  assert.equal(pressOn(shape), false, "the press should be claimed");
  assert.deepEqual(calls.selects, ["note-1"]);
  assert.deepEqual(calls.drags, ["note-1"]);
  assert.deepEqual(calls.page, []);
});

test("pressing an annotation already in the selection does not collapse it", () => {
  const { calls, shape } = renderShape(note, {
    partOfSelection: true,
    tool: "select",
  });

  pressOn(shape);
  assert.deepEqual(calls.selects, []);
  assert.deepEqual(calls.drags, ["note-1"]);
});

test("the eraser presses through the annotation to the page", () => {
  const { calls, shape } = renderShape(note, { tool: "eraser" });

  assert.equal(pressOn(shape), true, "the press should not be claimed");
  assert.deepEqual(calls.selects, []);
  assert.deepEqual(calls.drags, []);
  assert.deepEqual(calls.page, ["pointerdown"]);
});

test("the pencil presses through the annotation to the page", () => {
  const { calls, shape } = renderShape(note, { tool: "draw" });

  assert.deepEqual(calls.page, []);
  pressOn(shape);
  assert.deepEqual(calls.selects, []);
  assert.deepEqual(calls.drags, []);
  assert.deepEqual(calls.page, ["pointerdown"]);
});

test("a read-only document ignores presses on its annotations", () => {
  const { calls, shape } = renderShape(note, {
    readOnly: true,
    tool: "select",
  });

  assert.equal(pressOn(shape), true);
  assert.deepEqual(calls.selects, []);
  assert.deepEqual(calls.drags, []);
});

test("a right-click does not start a drag", () => {
  const { calls, shape } = renderShape(note, { tool: "select" });

  pressOn(shape, { button: 2, buttons: 2 });
  assert.deepEqual(calls.selects, []);
  assert.deepEqual(calls.drags, []);
});

test("a stylus's eraser end presses through the annotation to the page, whatever the tool", () => {
  for (const tool of ["select", "highlight", "draw"] as const) {
    const { calls, shape } = renderShape(note, { tool });

    assert.equal(
      fireEvent.pointerDown(shape, {
        button: 5,
        buttons: 32,
        pointerType: "pen",
      }),
      true,
      `the ${tool} tool should not claim the press`,
    );
    assert.deepEqual(calls.selects, []);
    assert.deepEqual(calls.drags, []);
    assert.deepEqual(calls.page, ["pointerdown"]);
  }
});

test("the highlight tool moves a highlight it is pressed on", () => {
  const { calls, shape } = renderShape(highlight, { tool: "highlight" });

  assert.equal(pressOn(shape), false, "the press should be claimed");
  assert.deepEqual(calls.selects, ["highlight-1"]);
  assert.deepEqual(calls.drags, ["highlight-1"]);
  assert.deepEqual(calls.page, []);
});

// Highlighting over a pen stroke, a note or anything else that is not a highlight highlights; it does not pick that mark up.
test("the highlight tool presses through an annotation that is not a highlight", () => {
  const { calls, shape } = renderShape(note, { tool: "highlight" });

  assert.equal(pressOn(shape), true, "the press should not be claimed");
  assert.deepEqual(calls.selects, []);
  assert.deepEqual(calls.drags, []);
  assert.deepEqual(calls.page, ["pointerdown"]);
});

test("a drawing tool presses through a mark of another kind to the page", () => {
  for (const tool of ["freehandHighlight", "freeText", "stickyNote"] as const) {
    const { calls, shape } = renderShape(highlight, { tool });

    assert.equal(pressOn(shape), true, `${tool} should not claim the press`);
    assert.deepEqual(calls.selects, []);
    assert.deepEqual(calls.drags, []);
    assert.deepEqual(calls.page, ["pointerdown"]);
  }
});

test("a drawing tool still takes hold of a mark of its own kind", () => {
  const { calls, shape } = renderShape(note, { tool: "stickyNote" });

  pressOn(shape);
  assert.deepEqual(calls.page, []);
});

test("hovering an annotation is reported both ways", () => {
  const { calls, shape } = renderShape(note);

  fireEvent.pointerEnter(shape);
  fireEvent.pointerLeave(shape);
  assert.deepEqual(calls.hovers, [true, false]);
});
