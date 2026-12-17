import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
} from "pdf-lib";

// Photos go in at full resolution and can be cropped without losing what is cropped away; blank pages and documents come in any size.

const HIDDEN_FILE_INPUT = 'input[type="file"].tabbedapp-hidden-input';
const RELOAD_TIMEOUT_MS = 45_000;
const MM = 72 / 25.4;

test.describe.configure({ timeout: 120_000 });

test("a blank page added between pages takes the size chosen for it", async ({
  page,
}) => {
  await openDocument(page);
  await page.getByRole("button", { name: "Show sidebar" }).click();
  const thumbnails = page.getByRole("button", { name: /^Page \d+$/ });
  await expect(thumbnails).toHaveCount(1);

  await page
    .getByRole("button", { name: "Add page or PDF at the end" })
    .click();
  await page
    .getByRole("button", { name: "Blank page, choose size…", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Add a blank page" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Size").selectOption({ label: "Photo 6 × 4 in" });
  await dialog.getByLabel("Orientation").selectOption("landscape");
  await expect(dialog.getByLabel("Width (mm)")).toHaveValue("152.4");
  await expect(dialog.getByLabel("Height (mm)")).toHaveValue("101.6");
  await dialog.getByRole("button", { name: "Add page" }).click();
  await expect(thumbnails).toHaveCount(2, { timeout: RELOAD_TIMEOUT_MS });

  const saved = await downloadCopy(page);
  const { width, height } = saved.getPage(1).getSize();
  expect(Math.round(width)).toBe(432);
  expect(Math.round(height)).toBe(288);
  // The page it was added beside keeps its own size.
  expect(saved.getPage(0).getSize()).toEqual({ width: 420, height: 800 });
});

test("a new blank document can be any size in millimetres", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New tab" }).click();
  await page
    .getByRole("menuitem", { name: "New Blank Page, Choose Size…" })
    .click();
  const dialog = page.getByRole("dialog", { name: "New blank page" });
  await dialog.getByLabel("Width (mm)").fill("100");
  await dialog.getByLabel("Height (mm)").fill("5");
  await expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
  await dialog.getByLabel("Height (mm)").fill("50");
  await expect(dialog.getByLabel("Size")).toHaveValue("custom");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".page-jump-control")).toBeVisible();

  const saved = await downloadCopy(page);
  const { width, height } = saved.getPage(0).getSize();
  expect(width).toBeCloseTo(100 * MM, 2);
  expect(height).toBeCloseTo(50 * MM, 2);
});

test("a photo keeps its own JPEG bytes, and a crop hides without losing anything until asked", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "showOpenFilePicker", {
      configurable: true,
      value: undefined,
    });
  });
  await openDocument(page);
  const photo = await jpegBytes(page, 2400, 1600);

  await page.getByRole("button", { name: "Image", exact: true }).click();
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "From file..." }).click();
  await (
    await chooserPromise
  ).setFiles({ buffer: photo, mimeType: "image/jpeg", name: "photo.jpg" });

  const image = page.locator(
    '.pdfdocumenteditor-image-stamp-layer image[href^="data:image/jpeg"]',
  );
  await expect(image).toHaveCount(1);
  // Every pixel, byte for byte: only the colour profile ahead of the image data is dropped.
  const kept = await image.getAttribute("href");
  expectSameImageData(kept!, photo);

  // Crop the left side in by dragging its handle.
  await page.getByRole("button", { name: "Crop image" }).click();
  const leftHandle = page.locator('[data-crop-handle="left"]');
  await expect(leftHandle).toBeVisible();
  const handleBox = (await leftHandle.boundingBox())!;
  await page.mouse.move(
    handleBox.x + handleBox.width / 2,
    handleBox.y + handleBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    handleBox.x + handleBox.width / 2 + 60,
    handleBox.y + handleBox.height / 2,
    { steps: 5 },
  );
  await page.mouse.up();
  const trimLeft = page.getByLabel("Trim left mm");
  await expect(trimLeft).not.toHaveValue("0");
  // And the top, by its millimetre box.
  await page.getByLabel("Trim top mm").fill("10");
  await page.getByRole("button", { name: "Finish cropping" }).click();
  await expect(leftHandle).toHaveCount(0);

  const frame = page.locator(".pdfdocumenteditor-image-stamp-layer svg");
  const viewBox = (await frame.getAttribute("viewBox"))!.split(" ").map(Number);
  expect(viewBox[0]).toBeGreaterThan(0.05);
  expect(viewBox[1]).toBeGreaterThan(0.05);
  // Still the whole photo underneath.
  expect(await image.getAttribute("href")).toBe(kept);

  // Saved, the crop travels beside the whole image.
  const saved = await downloadCopy(page);
  const stamp = savedStamp(saved);
  expect(stamp.crop).toHaveLength(4);
  expect(stamp.filter).toBe("DCTDecode");
  expect(stamp.width).toBe(2400);

  // Cutting the cropped area away makes the image smaller, and leaves no crop.
  await rightClickImage(page);
  await page.getByRole("menuitem", { name: "Remove cropped area" }).click();
  await expect(page.getByText(/Image is now .* \(was .*\)\./)).toBeVisible();
  await expect(frame).toHaveAttribute("viewBox", "0 0 1 1");
  const cut = (await image.getAttribute("href"))!;
  expect(cut.length).toBeLessThan(kept!.length);

  // Reducing to screen resolution shrinks it again.
  await rightClickImage(page);
  await page.getByRole("menuitem", { name: /96 dpi/ }).click();
  await expect(
    page.getByText(/Image is now .* \(was .*\)\./).last(),
  ).toBeVisible();
  await expect
    .poll(async () => (await image.getAttribute("href"))!.length)
    .toBeLessThan(cut.length);

  // Both are undoable.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => image.getAttribute("href")).toBe(cut);
});

// The image data, from the first scan to the end, is the photo's own.
function expectSameImageData(href: string, photo: Buffer) {
  const stored = Buffer.from(href.split(",")[1], "base64");
  const scan = photo.indexOf(Buffer.from([0xff, 0xda]));
  expect(scan).toBeGreaterThan(0);
  expect(stored.subarray(stored.length - (photo.length - scan))).toEqual(
    photo.subarray(scan),
  );
}

async function rightClickImage(page: Page) {
  const box = (await page
    .locator(".pdfdocumenteditor-image-stamp-layer svg")
    .boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, {
    button: "right",
  });
  await expect(page.getByRole("menu", { name: "Image" })).toBeVisible();
}

function savedStamp(saved: PDFDocument) {
  const annots = saved.getPage(0).node.Annots()!;
  for (let index = 0; index < annots.size(); index += 1) {
    const dict = saved.context.lookup(annots.get(index), PDFDict);
    if (dict.get(PDFName.of("Subtype"))?.toString() !== "/Stamp") {
      continue;
    }
    const crop = dict.lookupMaybe(PDFName.of("PANN_Crop"), PDFArray);
    const form = saved.context.lookup(
      dict.lookup(PDFName.of("AP"), PDFDict).get(PDFName.of("N")) as PDFRef,
    ) as PDFRawStream;
    const xObjects = form.dict
      .lookup(PDFName.of("Resources"), PDFDict)
      .lookup(PDFName.of("XObject"), PDFDict);
    const imageStream = saved.context.lookup(
      xObjects.get(xObjects.keys()[0]) as PDFRef,
    ) as PDFRawStream;
    return {
      crop: crop ? crop.asArray() : [],
      filter: imageStream.dict.get(PDFName.of("Filter"))?.toString().slice(1),
      width: Number(imageStream.dict.get(PDFName.of("Width"))?.toString()),
    };
  }
  throw new Error("no image stamp in the saved PDF");
}

async function downloadCopy(page: Page) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download a copy" }).click(),
  ]);
  return PDFDocument.load(await readFile(await download.path()));
}

async function openDocument(page: Page) {
  await page.goto("/");
  await page.locator(HIDDEN_FILE_INPUT).setInputFiles(await pdfPath());
  await expect(page.locator("canvas").first()).toBeVisible();
  await expect(page.locator(".page-jump-control")).toBeVisible();
}

// A photo-like JPEG drawn by the page's own canvas: noisy enough that its size means something.
async function jpegBytes(page: Page, width: number, height: number) {
  const dataUrl = await page.evaluate(
    ({ width, height }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d")!;
      const gradient = context.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, "#2a6");
      gradient.addColorStop(1, "#c43");
      context.fillStyle = gradient;
      context.fillRect(0, 0, width, height);
      for (let index = 0; index < 4000; index += 1) {
        context.fillStyle = `hsl(${index % 360} 60% 50%)`;
        context.fillRect((index * 97) % width, (index * 61) % height, 12, 12);
      }
      return canvas.toDataURL("image/jpeg", 0.92);
    },
    { width, height },
  );
  return Buffer.from(dataUrl.split(",")[1], "base64");
}

async function pdfPath() {
  const document = await PDFDocument.create();
  document.addPage([420, 800]);
  const directory = await mkdtemp(join(tmpdir(), "pdfdocumenteditor-photo-"));
  const path = join(directory, "blank.pdf");
  await writeFile(path, await document.save());
  return path;
}
