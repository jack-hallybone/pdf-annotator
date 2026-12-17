import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";

// A selection's toolbar is held inside the visible part of its page, so a scroll left it hanging away from its annotation. A scroll or zoom the reader makes, or a press outside the view, now drops the selection; a scroll the app makes, to show an annotation, keeps it.

const HIDDEN_FILE_INPUT = 'input[type="file"].tabbedapp-hidden-input';
const TOOLBAR = ".selection-delete-button";
const HIGHLIGHT = { x1: 60, x2: 300, y1: 700, y2: 730 };
const PAGE_SIZE: [number, number] = [420, 800];

test("a wheel scroll drops the selection and its toolbar", async ({ page }) => {
  await openAndSelect(page);
  await page.mouse.wheel(0, 240);
  await expect(page.locator(TOOLBAR)).toBeHidden();
});

test("a zoom drops the selection and its toolbar", async ({ page }) => {
  await openAndSelect(page);
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.locator(TOOLBAR)).toBeHidden();
});

test("a press outside the document view drops the selection", async ({
  page,
}) => {
  await openAndSelect(page);
  await page.locator(".tabbedapp-document-tab").first().click();
  await expect(page.locator(TOOLBAR)).toBeHidden();
});

test("a scroll the app makes keeps the selection", async ({ page }) => {
  await openAndSelect(page);
  await page.evaluate(() => {
    const root = document.querySelector(".pdfdocumenteditor-scroll-root");
    root?.scrollBy({ top: 40 });
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.querySelector(".pdfdocumenteditor-scroll-root")?.scrollTop ??
          0,
      ),
    )
    .toBeGreaterThan(0);
  await expect(page.locator(TOOLBAR)).toBeVisible();
});

async function openDocument(page: Page) {
  await page.goto("/");
  await page.locator(HIDDEN_FILE_INPUT).setInputFiles(await annotatedPdf());
  await expect(page.locator("canvas").first()).toBeVisible();
  await expect(page.locator(".page-jump-control")).toBeVisible();
}

async function openAndSelect(page: Page) {
  await openDocument(page);
  const box = await page
    .locator(".pdfdocumenteditor-page")
    .first()
    .boundingBox();
  if (!box) {
    throw new Error("The first page has no box to click into.");
  }

  const scale = box.width / PAGE_SIZE[0];
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.mouse.click(
    box.x + ((HIGHLIGHT.x1 + HIGHLIGHT.x2) / 2) * scale,
    box.y + (PAGE_SIZE[1] - (HIGHLIGHT.y1 + HIGHLIGHT.y2) / 2) * scale,
  );
  await expect(page.locator(TOOLBAR)).toBeVisible();
}

async function annotatedPdf() {
  const document = await PDFDocument.create();
  const first = document.addPage(PAGE_SIZE);
  for (const label of ["One", "Two", "Three"]) {
    const added = label === "One" ? first : document.addPage(PAGE_SIZE);
    added.drawText(label, { size: 24, x: 60, y: 600 });
  }

  const { context } = document;
  const annotation = context.obj({
    C: [1, 0.9, 0.2],
    CA: 0.4,
    Contents: PDFString.of(""),
    F: 4,
    QuadPoints: [
      HIGHLIGHT.x1,
      HIGHLIGHT.y2,
      HIGHLIGHT.x2,
      HIGHLIGHT.y2,
      HIGHLIGHT.x1,
      HIGHLIGHT.y1,
      HIGHLIGHT.x2,
      HIGHLIGHT.y1,
    ],
    Rect: [HIGHLIGHT.x1, HIGHLIGHT.y1, HIGHLIGHT.x2, HIGHLIGHT.y2],
    Subtype: "Highlight",
    Type: "Annot",
  });
  first.node.set(
    PDFName.of("Annots"),
    context.obj([context.register(annotation)]),
  );

  const directory = await mkdtemp(join(tmpdir(), "pdfdocumenteditor-dismiss-"));
  const path = join(directory, "annotated.pdf");
  await writeFile(path, await document.save());
  return path;
}
