// A JPEG goes into the PDF as the photo's own bytes, not re-encoded, so it keeps every pixel and its original quality. Only files a PDF reader shows exactly as a browser does are passed through; anything else returns null and is re-encoded instead.

export type PassthroughJpeg = {
  bytes: Uint8Array;
  height: number;
  // Clockwise degrees the camera asked for, from its EXIF orientation: 0, 90, 180 or 270.
  rotation: number;
  width: number;
};

const SOI = 0xd8;
const SOS = 0xda;
const EOI = 0xd9;
const APP0 = 0xe0;
const APP1 = 0xe1;
const APP14 = 0xee;
// Baseline, extended sequential and progressive Huffman: what every PDF reader decodes. Arithmetic-coded and lossless JPEGs are not passed through.
const PASSTHROUGH_FRAMES = new Set([0xc0, 0xc1, 0xc2]);
const ANY_FRAME = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);
// EXIF orientations that are a plain turn; the mirrored ones (2, 4, 5, 7) are re-encoded.
const ROTATION_FOR_ORIENTATION = new Map([
  [1, 0],
  [3, 180],
  [6, 90],
  [8, 270],
]);

// Drops the camera's metadata on the way: EXIF (where and when the photo was taken, and on what), XMP, IPTC, comments and colour profiles. The PDF draws the image in plain RGB, so a profile kept here would only make the screen show other colours than the print.
export function jpegForPdf(bytes: Uint8Array): PassthroughJpeg | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== SOI) {
    return null;
  }

  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let frame: { height: number; width: number } | null = null;
  let orientation = 1;
  let offset = 2;

  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      return null;
    }
    // Fill bytes: any number of 0xFF may come before a marker.
    let markerAt = offset + 1;
    while (markerAt < bytes.length && bytes[markerAt] === 0xff) {
      markerAt += 1;
    }
    const marker = bytes[markerAt];
    const lengthAt = markerAt + 1;
    if (marker === undefined || marker === EOI || marker === SOI) {
      return null;
    }
    if (lengthAt + 2 > bytes.length) {
      return null;
    }
    const length = bytes[lengthAt] * 0x100 + bytes[lengthAt + 1];
    const end = lengthAt + length;
    if (length < 2 || end > bytes.length) {
      return null;
    }
    const segment = bytes.subarray(markerAt - 1, end);
    const payload = bytes.subarray(lengthAt + 2, end);

    if (marker === SOS) {
      if (!frame) {
        return null;
      }
      // Everything from the first scan on is image data, kept as it is.
      kept.push(bytes.subarray(markerAt - 1));
      const rotation = ROTATION_FOR_ORIENTATION.get(orientation);
      if (rotation === undefined) {
        return null;
      }
      return { bytes: concat(kept), rotation, ...frame };
    }

    if (ANY_FRAME.has(marker)) {
      if (
        frame ||
        !PASSTHROUGH_FRAMES.has(marker) ||
        payload.length < 6 ||
        payload[0] !== 8
      ) {
        return null;
      }
      const components = payload[5];
      // Grey or YCbCr colour; a four-channel (CMYK) file is re-encoded.
      if (components !== 1 && components !== 3) {
        return null;
      }
      frame = {
        height: payload[1] * 0x100 + payload[2],
        width: payload[3] * 0x100 + payload[4],
      };
      if (frame.height === 0 || frame.width === 0) {
        return null;
      }
      kept.push(segment);
    } else if (marker === APP1) {
      orientation = exifOrientation(payload) ?? orientation;
    } else if (marker === APP14) {
      // Adobe's marker says whether three channels are YCbCr (1) or plain RGB (0); a PDF reader assumes YCbCr, so only that is passed through.
      if (
        payload.length >= 12 &&
        ascii(payload, 0, 5) === "Adobe" &&
        payload[11] !== 1
      ) {
        return null;
      }
      kept.push(segment);
    } else if (marker === APP0 || marker < 0xe0 || marker > 0xef) {
      // JFIF and every table the decoder needs; COM (0xFE) is dropped below.
      if (marker !== 0xfe) {
        kept.push(segment);
      }
    }
    // Any other APPn is metadata, and is dropped.

    offset = end;
  }

  return null;
}

// The orientation tag (0x0112) in IFD0 of an EXIF block, or null if there is none to read.
export function exifOrientation(payload: Uint8Array): number | null {
  if (payload.length < 14 || ascii(payload, 0, 6) !== "Exif\0\0") {
    return null;
  }
  const tiff = payload.subarray(6);
  const order = ascii(tiff, 0, 2);
  if (order !== "II" && order !== "MM") {
    return null;
  }
  const little = order === "II";
  const u16 = (at: number) =>
    at + 2 > tiff.length
      ? null
      : little
        ? tiff[at] + tiff[at + 1] * 0x100
        : tiff[at] * 0x100 + tiff[at + 1];
  const u32 = (at: number) =>
    at + 4 > tiff.length
      ? null
      : little
        ? tiff[at] +
          tiff[at + 1] * 0x100 +
          tiff[at + 2] * 0x10000 +
          tiff[at + 3] * 0x1000000
        : tiff[at] * 0x1000000 +
          tiff[at + 1] * 0x10000 +
          tiff[at + 2] * 0x100 +
          tiff[at + 3];

  if (u16(2) !== 42) {
    return null;
  }
  const ifd = u32(4);
  const count = ifd === null ? null : u16(ifd);
  if (ifd === null || count === null) {
    return null;
  }
  for (let index = 0; index < count; index += 1) {
    const entry = ifd + 2 + index * 12;
    if (u16(entry) === 0x0112) {
      return u16(entry + 8);
    }
  }
  return null;
}

function ascii(bytes: Uint8Array, start: number, end: number) {
  return bytes.length < end
    ? ""
    : String.fromCharCode(...bytes.subarray(start, end));
}

function concat(parts: Uint8Array[]) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
