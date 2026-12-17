import assert from "node:assert/strict";
import { test } from "node:test";
import {
  sweepFocusIndex,
  sweepRangeOnPage,
} from "../src/pdfdocumenteditor/textHighlightSweep.ts";

const forward = { anchorPage: 1, anchorIndex: 5, focusPage: 3, focusIndex: 2 };
const backward = { anchorPage: 3, anchorIndex: 5, focusPage: 1, focusIndex: 2 };

test("a forward sweep covers the anchor page from the anchor on, the pages between whole, and the focus page up to the focus", () => {
  assert.deepEqual(sweepRangeOnPage(forward, 1, 10), { start: 5, end: 9 });
  assert.deepEqual(sweepRangeOnPage(forward, 2, 7), { start: 0, end: 6 });
  assert.deepEqual(sweepRangeOnPage(forward, 3, 10), { start: 0, end: 2 });
  assert.equal(sweepRangeOnPage(forward, 0, 10), null);
  assert.equal(sweepRangeOnPage(forward, 4, 10), null);
});

test("a backward sweep covers the anchor page up to the anchor and the focus page from the focus on", () => {
  assert.deepEqual(sweepRangeOnPage(backward, 3, 10), { start: 0, end: 5 });
  assert.deepEqual(sweepRangeOnPage(backward, 2, 4), { start: 0, end: 3 });
  assert.deepEqual(sweepRangeOnPage(backward, 1, 10), { start: 2, end: 9 });
});

test("a focus above all of a following page's text, or below all of an earlier page's, covers none of that page", () => {
  assert.equal(sweepRangeOnPage({ ...forward, focusIndex: -1 }, 3, 10), null);
  assert.equal(sweepRangeOnPage({ ...backward, focusIndex: 10 }, 1, 10), null);
  assert.equal(sweepRangeOnPage(forward, 2, 0), null);
});

const hit = (index: number, x: number, y: number) => ({
  index,
  text: "a",
  rect: { x1: x, y1: y, x2: x + 10, y2: y + 10 },
  viewportRect: { x, y, width: 10, height: 10 },
});
const lines = [
  hit(0, 0, 100),
  hit(1, 10, 100),
  hit(2, 0, 200),
  hit(3, 10, 200),
];

test("the focus is the character on the pointer's line nearest it", () => {
  assert.equal(sweepFocusIndex({ x: 12, y: 105 }, lines, true), 1);
  assert.equal(sweepFocusIndex({ x: -40, y: 205 }, lines, true), 2);
});

test("off any line, the focus is the last character above sweeping forward, or the first below sweeping backward", () => {
  assert.equal(sweepFocusIndex({ x: 0, y: 160 }, lines, true), 1);
  assert.equal(sweepFocusIndex({ x: 0, y: 160 }, lines, false), 2);
  assert.equal(sweepFocusIndex({ x: 0, y: 10 }, lines, true), -1);
  assert.equal(sweepFocusIndex({ x: 0, y: 400 }, lines, false), 4);
});
