import assert from "node:assert/strict";
import test from "node:test";
import {
  cropFromHandle,
  fullImageFrame,
  imageSideShownAt,
  isValidCrop,
  rectForCrop,
  trimOnScreenSide,
  withImageCrop,
  withTrimOnScreenSide,
} from "../src/pdfdocumenteditor/imageCrop";
import { imageStampAspectRatio } from "../src/pdfdocumenteditor/annotationGeometry";
import type {
  ImageStampAnnotation,
  PdfRect,
} from "../src/pdfdocumenteditor/types";

function close(actual: PdfRect, expected: PdfRect, label: string) {
  for (const key of ["x1", "x2", "y1", "y2"] as const) {
    assert.ok(
      Math.abs(actual[key] - expected[key]) < 1e-6,
      `${label}: ${key} ${actual[key]} != ${expected[key]}`,
    );
  }
}

function photo(overrides: Partial<ImageStampAnnotation> = {}) {
  return {
    comment: "",
    heightPx: 300,
    id: "photo",
    imageData: "",
    kind: "imageStamp",
    mimeType: "image/jpeg",
    pageIndex: 0,
    rect: { x1: 100, x2: 400, y1: 100, y2: 300 },
    widthPx: 450,
    ...overrides,
  } satisfies ImageStampAnnotation;
}

test("the whole frame and the visible rect are each other's inverse, at every turn", () => {
  const crop = { left: 0.1, top: 0.25, right: 0.3, bottom: 0.05 };
  const full = { x1: 50, x2: 350, y1: 80, y2: 280 };
  for (const rotation of [0, 90, 180, 270]) {
    const rect = rectForCrop(full, crop, rotation);
    close(fullImageFrame(rect, crop, rotation), full, `rotation ${rotation}`);
  }
});

test("cropping one side leaves the rest of the image where it was", () => {
  // Unturned: hiding the left fifth moves the visible box's left edge in by a fifth, and nothing else.
  const full = { x1: 0, x2: 500, y1: 0, y2: 200 };
  const rect = rectForCrop(full, { left: 0.2, top: 0, right: 0, bottom: 0 }, 0);
  close(rect, { x1: 100, x2: 500, y1: 0, y2: 200 }, "left crop");
  const top = rectForCrop(full, { left: 0, top: 0.5, right: 0, bottom: 0 }, 0);
  close(top, { x1: 0, x2: 500, y1: 0, y2: 100 }, "top crop is the high-y half");
  // Turned a quarter clockwise, the image's left side shows at the top of the page.
  const turned = rectForCrop(
    full,
    { left: 0.2, top: 0, right: 0, bottom: 0 },
    90,
  );
  const centre = {
    x: (turned.x1 + turned.x2) / 2,
    y: (turned.y1 + turned.y2) / 2,
  };
  assert.ok(Math.abs(centre.x - 250) < 1e-6);
  assert.ok(centre.y < 100, "the visible part moved down the page");
});

test("a handle moves only the sides it names, and never past the other side", () => {
  const none = { left: 0, top: 0, right: 0, bottom: 0 };
  assert.deepEqual(cropFromHandle(none, "top-left", { x: 0.2, y: 0.3 }), {
    left: 0.2,
    top: 0.3,
    right: 0,
    bottom: 0,
  });
  assert.deepEqual(cropFromHandle(none, "right", { x: 0.75, y: 0.9 }), {
    left: 0,
    top: 0,
    right: 0.25,
    bottom: 0,
  });
  const crossed = cropFromHandle(
    { left: 0.6, top: 0, right: 0, bottom: 0 },
    "right",
    { x: 0.1, y: 0 },
  );
  assert.ok(isValidCrop(crossed));
  assert.ok(crossed.left + crossed.right < 1);
});

test("a crop keeps the aspect ratio of the part that shows", () => {
  const cropped = withImageCrop(photo(), {
    left: 0.5,
    top: 0,
    right: 0,
    bottom: 0,
  });
  // 225 of 450 pixels across, all 300 down.
  assert.equal(imageStampAspectRatio(cropped), 0.75);
  assert.equal(
    (cropped.rect.x2 - cropped.rect.x1) / (cropped.rect.y2 - cropped.rect.y1),
    0.75,
  );
  const uncropped = withImageCrop(cropped, {
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
  });
  assert.equal(uncropped.crop, undefined);
  close(uncropped.rect, photo().rect, "crop taken away again");
});

test("trims are read and set by the side of the screen they show on", () => {
  assert.equal(imageSideShownAt("top", 0), "top");
  assert.equal(imageSideShownAt("top", 90), "left");
  assert.equal(imageSideShownAt("right", 90), "top");
  assert.equal(imageSideShownAt("left", 270), "top");

  const turned = photo({ rotation: 90 });
  // 300 units across the unturned image; 30 off its left is 30 off the top of the screen.
  const trimmed = withTrimOnScreenSide(turned, "top", 90, 30);
  assert.ok(Math.abs((trimmed.crop?.left ?? 0) - 0.1) < 1e-9);
  assert.ok(Math.abs(trimOnScreenSide(trimmed, "top", 90) - 30) < 1e-9);
});
