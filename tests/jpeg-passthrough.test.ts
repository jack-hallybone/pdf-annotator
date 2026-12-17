import assert from "node:assert/strict";
import test from "node:test";
import {
  exifOrientation,
  jpegForPdf,
} from "../src/pdfdocumenteditor/jpegPassthrough";

// 8x4 test photos: two blue and red halves. EXIF_6 says "turn 90 degrees clockwise" and carries a camera name and a comment; MIRRORED's orientation (2) is a flip; CMYK is four-channel; PROGRESSIVE has no metadata at all.
const EXIF_6 = bytes(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/4QA2RXhpZgAATU0AKgAAAAgAAgEPAAIAAAAIAAAAJgESAAMAAAABAAYAAAAAAABUZXN0Q2FtAP/+AA1zZWNyZXQgbm90Zf/bAEMAAgEBAQEBAgEBAQICAgICBAMCAgICBQQEAwQGBQYGBgUGBgYHCQgGBwkHBgYICwgJCgoKCgoGCAsMCwoMCQoKCv/bAEMBAgICAgICBQMDBQoHBgcKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCv/AABEIAAQACAMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGRoQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/xAAfAQADAQEBAQEBAQEBAAAAAAAAAQIDBAUGBwgJCgv/xAC1EQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/APhH4O/8xH/tj/7PRRRXq/SW/wCT2Zr/ANwP/Uaif3H9HP8A5M1lf/cf/wBSKx//2Q==",
);
const PROGRESSIVE = bytes(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgr/2wBDAQICAgICAgUDAwUKBwYHCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgr/wgARCAAEAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAVAQEBAAAAAAAAAAAAAAAAAAAEB//aAAwDAQACEAMQAAABhAVcf//EABUQAQEAAAAAAAAAAAAAAAAAAAAF/9oACAEBAAEFAo7/xAAaEQAABwAAAAAAAAAAAAAAAAAAAgQHNoKz/9oACAEDAQE/AW5hqW+hx//EABoRAAAHAAAAAAAAAAAAAAAAAAACBAc2grP/2gAIAQIBAT8BcubKqZkH/8QAFhAAAwAAAAAAAAAAAAAAAAAAAAOB/9oACAEBAAY/AmQ//8QAFhAAAwAAAAAAAAAAAAAAAAAAAIHw/9oACAEBAAE/Ias//9oADAMBAAIAAwAAABAP/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPxAp/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPxAd/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxAv/9k=",
);
const CMYK = bytes(
  "/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwACAQEBAQECAQEBAgICAgIEAwICAgIFBAQDBAYFBgYGBQYGBgcJCAYHCQcGBggLCAkKCgoKCgYICwwLCgwJCgoK/8AAFAgABAAIBEMRAE0RAFkRAEsRAP/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAA4EQwBNAFkASwAAPwDzf/g1y/5rn/3LP/uWr8i/En/LH/gX9Ksf8HRv/NDP+5m/9xNfv5X/2Q==",
);
const MIRRORED = bytes(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAIAAAAAAAD/2wBDAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgr/2wBDAQICAgICAgUDAwUKBwYHCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgr/wAARCAAEAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD4R+Dv/MR/7Y/+z0UUV6v0lv8Ak9ma/wDcD/1Gon9x/Rz/AOTNZX/3H/8AUisf/9k=",
);

function bytes(base64: string) {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

function contains(haystack: Uint8Array, text: string) {
  return Buffer.from(haystack).includes(Buffer.from(text, "latin1"));
}

test("a camera JPEG goes in as its own image data, turned as the camera asked, without its metadata", () => {
  const jpeg = jpegForPdf(EXIF_6);
  assert.ok(jpeg);
  assert.equal(jpeg.width, 8);
  assert.equal(jpeg.height, 4);
  assert.equal(jpeg.rotation, 90);
  assert.ok(contains(EXIF_6, "TestCam") && contains(EXIF_6, "secret note"));
  assert.ok(!contains(jpeg.bytes, "Exif"), "EXIF was kept");
  assert.ok(!contains(jpeg.bytes, "TestCam"), "the camera name was kept");
  assert.ok(!contains(jpeg.bytes, "secret note"), "the comment was kept");
  // Everything from the first scan on is untouched.
  const scan = Buffer.from(EXIF_6).indexOf(Buffer.from([0xff, 0xda]));
  assert.deepEqual(
    Buffer.from(
      jpeg.bytes.subarray(jpeg.bytes.length - (EXIF_6.length - scan)),
    ),
    Buffer.from(EXIF_6.subarray(scan)),
  );
});

test("a progressive JPEG with nothing to strip passes through byte for byte", () => {
  const jpeg = jpegForPdf(PROGRESSIVE);
  assert.ok(jpeg);
  assert.equal(jpeg.rotation, 0);
  assert.deepEqual(Buffer.from(jpeg.bytes), Buffer.from(PROGRESSIVE));
});

test("a JPEG a PDF reader would show differently is left to be re-encoded", () => {
  assert.equal(jpegForPdf(CMYK), null, "four-channel");
  assert.equal(jpegForPdf(MIRRORED), null, "mirrored orientation");
  assert.equal(jpegForPdf(PROGRESSIVE.subarray(0, 200)), null, "truncated");
  assert.equal(jpegForPdf(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), null);
});

test("the orientation tag is read in either byte order", () => {
  const motorola = [
    ..."Exif\0\0".split("").map((c) => c.charCodeAt(0)),
    0x4d,
    0x4d,
    0,
    42,
    0,
    0,
    0,
    8,
    0,
    1,
    0x01,
    0x12,
    0,
    3,
    0,
    0,
    0,
    1,
    0,
    8,
    0,
    0,
  ];
  const intel = [
    ..."Exif\0\0".split("").map((c) => c.charCodeAt(0)),
    0x49,
    0x49,
    42,
    0,
    8,
    0,
    0,
    0,
    1,
    0,
    0x12,
    0x01,
    3,
    0,
    1,
    0,
    0,
    0,
    3,
    0,
    0,
    0,
  ];
  assert.equal(exifOrientation(new Uint8Array(motorola)), 8);
  assert.equal(exifOrientation(new Uint8Array(intel)), 3);
  assert.equal(exifOrientation(new Uint8Array(10)), null);
});
