// The two tools that make a placed image smaller, both on request only: cutting away what its crop hides, and lowering its resolution to what it needs at the size it is printed.
import { encodeBitmapAsBase64, MAX_IMAGE_STAMP_BYTES } from "./imageImport";
import { uint8ArrayToArrayBuffer } from "../bytes";
import {
  imageCrop,
  isCropped,
  visiblePixelSize,
  withoutCrop,
} from "./imageCrop";
import type { ImageStampAnnotation, ImageStampMimeType } from "./types";

// Lower than an import's re-encode: the point of this tool is a smaller file, and at the resolutions it offers a print still cannot tell.
const REDUCED_JPEG_QUALITY = 0.85;
const CUT_JPEG_QUALITY = 0.95;

export const REDUCE_TARGET_DPI = [300, 150, 96] as const;

export type ReencodedImage = {
  annotation: ImageStampAnnotation;
  bytesAfter: number;
  bytesBefore: number;
};

export function imageStampByteSize(
  annotation: Pick<ImageStampAnnotation, "imageData">,
) {
  return Math.floor((annotation.imageData.length * 3) / 4);
}

// Pixels per inch of the part that shows, at the width it is printed; `widthMm` is the visible width on the page.
export function imageStampDpi(
  annotation: ImageStampAnnotation,
  widthMm: number,
) {
  const inches = widthMm / 25.4;
  return inches > 0 ? visiblePixelSize(annotation).width / inches : 0;
}

export async function removeCroppedArea(
  annotation: ImageStampAnnotation,
): Promise<ReencodedImage | null> {
  if (!isCropped(annotation.crop)) {
    return null;
  }
  const crop = imageCrop(annotation);
  const bitmap = await decodeStamp(annotation);
  try {
    const left = Math.round(crop.left * bitmap.width);
    const top = Math.round(crop.top * bitmap.height);
    const width = Math.max(
      1,
      bitmap.width - left - Math.round(crop.right * bitmap.width),
    );
    const height = Math.max(
      1,
      bitmap.height - top - Math.round(crop.bottom * bitmap.height),
    );
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Could not prepare the image.");
    }
    context.drawImage(bitmap, left, top, width, height, 0, 0, width, height);
    const data = await encodeBitmapAsBase64(
      canvas,
      { height, width },
      annotation.mimeType,
      CUT_JPEG_QUALITY,
    );
    return result(annotation, {
      ...withoutCrop(annotation),
      heightPx: height,
      imageData: data,
      widthPx: width,
    });
  } finally {
    bitmap.close();
  }
}

// Null when the image is already at or under `targetDpi`, as there is then nothing to take away.
export async function reduceImageResolution(
  annotation: ImageStampAnnotation,
  targetDpi: number,
  widthMm: number,
): Promise<ReencodedImage | null> {
  const dpi = imageStampDpi(annotation, widthMm);
  if (!(dpi > targetDpi)) {
    return null;
  }
  const scale = targetDpi / dpi;
  const bitmap = await decodeStamp(annotation);
  try {
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Could not prepare the image.");
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    // A PNG with nothing transparent in it is a photo or a scan, and goes much smaller as a JPEG.
    const mimeType: ImageStampMimeType =
      annotation.mimeType === "image/jpeg" || isOpaque(context, width, height)
        ? "image/jpeg"
        : "image/png";
    const data = await encodeBitmapAsBase64(
      canvas,
      { height, width },
      mimeType,
      REDUCED_JPEG_QUALITY,
    );
    return result(annotation, {
      ...annotation,
      heightPx: height,
      imageData: data,
      mimeType,
      widthPx: width,
    });
  } finally {
    bitmap.close();
  }
}

function result(
  before: ImageStampAnnotation,
  after: ImageStampAnnotation,
): ReencodedImage {
  if (after.imageData.length > MAX_IMAGE_STAMP_BYTES) {
    throw new Error("The image could not be made smaller.");
  }
  return {
    annotation: after,
    bytesAfter: imageStampByteSize(after),
    bytesBefore: imageStampByteSize(before),
  };
}

// As stored: a kept JPEG has had its orientation tag taken out (jpegPassthrough.ts), and the rest never had one, so nothing is turned twice.
async function decodeStamp(annotation: ImageStampAnnotation) {
  // Decoded here, not fetched as a data: URL, which the app's connect-src does not allow.
  const binary = atob(annotation.imageData);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return createImageBitmap(
    new Blob([uint8ArrayToArrayBuffer(bytes)], { type: annotation.mimeType }),
    { imageOrientation: "none" },
  );
}

function isOpaque(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
) {
  const pixels = context.getImageData(0, 0, width, height).data;
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] !== 255) {
      return false;
    }
  }
  return true;
}

export function formatByteSize(bytes: number) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
