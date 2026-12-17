// A cropped image keeps all of its pixels: `crop` says how much of each side is hidden, as fractions of the image's width or height, and `rect` is the part left showing. The whole image's frame follows from the two.
import type { ImageCrop, ImageStampAnnotation, PdfRect } from "./types";

/* The image's crop in the file, as [left top right bottom] fractions: PDF has no crop of its own for an annotation's appearance, so like the star (annotationBookmarkKey.ts) it is a private key other readers ignore. They still show the crop, which is drawn by the appearance's clip. */
export const IMAGE_CROP_KEY = "PANN_Crop";

export const NO_CROP: ImageCrop = { left: 0, top: 0, right: 0, bottom: 0 };

// The least of the image left showing across and down: a crop never hides all of it.
export const MIN_VISIBLE_FRACTION = 0.01;

export function imageCrop(annotation: Pick<ImageStampAnnotation, "crop">) {
  return annotation.crop ?? NO_CROP;
}

export function isCropped(crop: ImageCrop | undefined) {
  return Boolean(
    crop &&
    (crop.left > 0 || crop.top > 0 || crop.right > 0 || crop.bottom > 0),
  );
}

export function isValidCrop(crop: ImageCrop) {
  const sides = [crop.left, crop.top, crop.right, crop.bottom];
  return (
    sides.every((side) => Number.isFinite(side) && side >= 0 && side < 1) &&
    1 - crop.left - crop.right >= MIN_VISIBLE_FRACTION &&
    1 - crop.top - crop.bottom >= MIN_VISIBLE_FRACTION
  );
}

// Left as it was when it would hide too much, so a crop is never invalid.
export function clampedCrop(crop: ImageCrop): ImageCrop {
  const side = (value: number) =>
    Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;
  let { left, top, right, bottom } = {
    left: side(crop.left),
    top: side(crop.top),
    right: side(crop.right),
    bottom: side(crop.bottom),
  };
  const across = 1 - MIN_VISIBLE_FRACTION;
  if (left + right > across) {
    const over = left + right - across;
    const share = left / Math.max(left + right, Number.EPSILON);
    left -= over * share;
    right -= over * (1 - share);
  }
  if (top + bottom > across) {
    const over = top + bottom - across;
    const share = top / Math.max(top + bottom, Number.EPSILON);
    top -= over * share;
    bottom -= over * (1 - share);
  }
  return { left, top, right, bottom };
}

export function visibleFraction(crop: ImageCrop) {
  return {
    height: 1 - crop.top - crop.bottom,
    width: 1 - crop.left - crop.right,
  };
}

// The visible pixel size: the aspect ratio `rect` keeps.
export function visiblePixelSize(
  annotation: Pick<ImageStampAnnotation, "crop" | "heightPx" | "widthPx">,
) {
  const visible = visibleFraction(imageCrop(annotation));
  return {
    height: Math.max(1, annotation.heightPx * visible.height),
    width: Math.max(1, annotation.widthPx * visible.width),
  };
}

// The whole image's frame, cropped part included, in the same unturned space as `rect`: `rect` turns about its own centre, and the whole image turns with it, so the whole frame's centre is the visible centre moved back by the crop's offset, turned.
export function fullImageFrame(
  rect: PdfRect,
  crop: ImageCrop,
  rotation: number,
): PdfRect {
  const visible = visibleFraction(crop);
  const fullWidth = Math.abs(rect.x2 - rect.x1) / visible.width;
  const fullHeight = Math.abs(rect.y2 - rect.y1) / visible.height;
  // Where the visible centre sits from the whole image's centre, image right and image up (PDF space).
  const offset = {
    x: ((crop.left - crop.right) / 2) * fullWidth,
    y: ((crop.bottom - crop.top) / 2) * fullHeight,
  };
  const turned = turnOffset(offset, rotation);
  const centre = {
    x: (rect.x1 + rect.x2) / 2 - turned.x,
    y: (rect.y1 + rect.y2) / 2 - turned.y,
  };
  return {
    x1: centre.x - fullWidth / 2,
    x2: centre.x + fullWidth / 2,
    y1: centre.y - fullHeight / 2,
    y2: centre.y + fullHeight / 2,
  };
}

// The `rect` a crop leaves showing of a whole image frame (the inverse of fullImageFrame).
export function rectForCrop(
  full: PdfRect,
  crop: ImageCrop,
  rotation: number,
): PdfRect {
  const fullWidth = full.x2 - full.x1;
  const fullHeight = full.y2 - full.y1;
  const visible = visibleFraction(crop);
  const width = fullWidth * visible.width;
  const height = fullHeight * visible.height;
  const turned = turnOffset(
    {
      x: ((crop.left - crop.right) / 2) * fullWidth,
      y: ((crop.bottom - crop.top) / 2) * fullHeight,
    },
    rotation,
  );
  const centre = {
    x: (full.x1 + full.x2) / 2 + turned.x,
    y: (full.y1 + full.y2) / 2 + turned.y,
  };
  return {
    x1: centre.x - width / 2,
    x2: centre.x + width / 2,
    y1: centre.y - height / 2,
    y2: centre.y + height / 2,
  };
}

// A clockwise turn as seen on screen, which in Y-up PDF space is (x, y) -> (y, -x) per quarter.
export function turnOffset(offset: { x: number; y: number }, rotation: number) {
  const quarters = ((Math.round(rotation / 90) % 4) + 4) % 4;
  let { x, y } = offset;
  for (let index = 0; index < quarters; index += 1) {
    [x, y] = [y, -x];
  }
  return { x: x + 0, y: y + 0 };
}

// Image sides in screen order (top, right, bottom, left) for an image turned clockwise by `rotation`: the side of the image that shows at each screen side.
const IMAGE_SIDES = ["top", "right", "bottom", "left"] as const;
export type CropSide = (typeof IMAGE_SIDES)[number];

export function imageSideShownAt(screenSide: CropSide, rotation: number) {
  const quarters = ((Math.round(rotation / 90) % 4) + 4) % 4;
  const index = IMAGE_SIDES.indexOf(screenSide);
  return IMAGE_SIDES[(index - quarters + 4) % 4];
}

// The image dimension (in the unturned frame) that a side's fraction is measured against.
export function sideIsAcross(side: CropSide) {
  return side === "left" || side === "right";
}

export function imageStampDataUrl(
  annotation: Pick<ImageStampAnnotation, "imageData" | "mimeType">,
) {
  return `data:${annotation.mimeType};base64,${annotation.imageData}`;
}

// The eight crop handles, named by the sides of the image (unturned) each one moves.
export type CropHandle =
  | "top-left"
  | "top"
  | "top-right"
  | "right"
  | "bottom-right"
  | "bottom"
  | "bottom-left"
  | "left";

export const CROP_HANDLES: readonly CropHandle[] = [
  "top-left",
  "top",
  "top-right",
  "right",
  "bottom-right",
  "bottom",
  "bottom-left",
  "left",
];

// Where the handle sits on the whole image, as fractions from its top-left corner.
export function cropHandlePosition(handle: CropHandle, crop: ImageCrop) {
  const x = handle.includes("left")
    ? crop.left
    : handle.includes("right")
      ? 1 - crop.right
      : (crop.left + 1 - crop.right) / 2;
  const y = handle.includes("top")
    ? crop.top
    : handle.includes("bottom")
      ? 1 - crop.bottom
      : (crop.top + 1 - crop.bottom) / 2;
  return { x, y };
}

// The crop after a handle is dragged to `point` on the whole image (fractions from its top-left corner): only the sides the handle names move, and never past the opposite side.
export function cropFromHandle(
  crop: ImageCrop,
  handle: CropHandle,
  point: { x: number; y: number },
): ImageCrop {
  const next = { ...crop };
  const fit = (value: number) => Math.min(Math.max(value, 0), 1);
  if (handle.includes("left")) {
    next.left = Math.min(fit(point.x), 1 - crop.right - MIN_VISIBLE_FRACTION);
  }
  if (handle.includes("right")) {
    next.right = Math.min(
      fit(1 - point.x),
      1 - crop.left - MIN_VISIBLE_FRACTION,
    );
  }
  if (handle.includes("top")) {
    next.top = Math.min(fit(point.y), 1 - crop.bottom - MIN_VISIBLE_FRACTION);
  }
  if (handle.includes("bottom")) {
    next.bottom = Math.min(
      fit(1 - point.y),
      1 - crop.top - MIN_VISIBLE_FRACTION,
    );
  }
  return clampedCrop(next);
}

// The same image with a new crop: the whole image stays where it is on the page, and `rect` becomes the part the new crop leaves showing.
export function withImageCrop(
  annotation: ImageStampAnnotation,
  crop: ImageCrop,
  full = fullImageFrame(
    annotation.rect,
    imageCrop(annotation),
    annotation.rotation ?? 0,
  ),
): ImageStampAnnotation {
  const next = clampedCrop(crop);
  return {
    ...withoutCrop(annotation),
    ...(isCropped(next) ? { crop: next } : {}),
    rect: rectForCrop(full, next, annotation.rotation ?? 0),
  };
}

// How much of the image a side of the screen hides, in PDF units on the page; `turn` is the image's rotation plus the page's.
export function trimOnScreenSide(
  annotation: ImageStampAnnotation,
  screenSide: CropSide,
  turn: number,
) {
  const crop = imageCrop(annotation);
  const full = fullImageFrame(annotation.rect, crop, annotation.rotation ?? 0);
  const side = imageSideShownAt(screenSide, turn);
  const length = sideIsAcross(side) ? full.x2 - full.x1 : full.y2 - full.y1;
  return crop[side] * length;
}

export function withTrimOnScreenSide(
  annotation: ImageStampAnnotation,
  screenSide: CropSide,
  turn: number,
  trim: number,
) {
  const crop = imageCrop(annotation);
  const full = fullImageFrame(annotation.rect, crop, annotation.rotation ?? 0);
  const side = imageSideShownAt(screenSide, turn);
  const length = sideIsAcross(side) ? full.x2 - full.x1 : full.y2 - full.y1;
  const opposite = {
    left: "right",
    right: "left",
    top: "bottom",
    bottom: "top",
  } as const;
  const most = 1 - crop[opposite[side]] - MIN_VISIBLE_FRACTION;
  const fraction = Math.min(
    Math.max(trim / Math.max(length, Number.EPSILON), 0),
    most,
  );
  return withImageCrop(annotation, { ...crop, [side]: fraction }, full);
}

export function withoutCrop(
  annotation: ImageStampAnnotation,
): ImageStampAnnotation {
  const copy = { ...annotation };
  delete copy.crop;
  return copy;
}
