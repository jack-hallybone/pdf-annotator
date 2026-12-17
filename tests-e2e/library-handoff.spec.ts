import { expect, test, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";

// The reference manager, on the same origin, hands a library PDF's file handle to the annotator. Here a page of this origin does what it does: writes a real file into the origin's private file system, listens on the handoff channel, and opens the annotator at ?open=<id>; when the annotator asks for that id it answers with the handle, and waits to hear it was opened.

const TAB = ".tabbedapp-document-tab";
const NAME = "library-paper.pdf";

// Resolves with how many times the annotator asked, once it says it opened the file.
function serveHandoff(page: Page, bytes: number[], id: string) {
  return page.evaluate(
    async ({ bytes, name, id }) => {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(new Uint8Array(bytes));
      await writable.close();

      const channel = new BroadcastChannel("pdf-annotator-handoff");
      let requests = 0;
      const opened = new Promise<number>((resolve) => {
        channel.onmessage = (event) => {
          if (event.data?.id !== id) return;
          if (event.data.type === "request") {
            requests += 1;
            channel.postMessage({ type: "handle", id, handle });
          } else if (event.data.type === "opened") {
            channel.close();
            resolve(requests);
          }
        };
      });
      (window as unknown as { handoffOpened: Promise<number> }).handoffOpened =
        opened;
    },
    { bytes, name: NAME, id },
  );
}

test("a PDF the reference manager hands over opens, and Save writes back to its file", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const id = "handoff-1";
  await serveHandoff(page, Array.from(await pdfBytes()), id);

  const annotator = await context.newPage();
  await annotator.goto(`/?open=${id}`);
  await expect(annotator.locator(TAB)).toHaveText([/library-paper/]);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { handoffOpened: Promise<number> }).handoffOpened,
    ),
  ).toBeGreaterThan(0);
  // The address no longer names the handoff, so a reload asks for nothing.
  expect(new URL(annotator.url()).searchParams.has("open")).toBe(false);

  const before = await fileBytes(page);
  await drawStroke(annotator);
  await expect(annotator.locator(".tabbedapp-tab-close-dirty")).toHaveCount(1);
  await annotator.keyboard.press("Control+s");
  await expect.poll(() => fileBytes(page)).not.toEqual(before);
  await expect(annotator.locator(".tabbedapp-tab-close-dirty")).toHaveCount(0);
  const saved = await PDFDocument.load(new Uint8Array(await fileBytes(page)));
  expect(saved.getPage(0).node.Annots()?.size()).toBe(1);
});

test("an answer for another id, or no answer at all, opens nothing", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await serveHandoff(page, Array.from(await pdfBytes()), "someone-else");

  const annotator = await context.newPage();
  await annotator.goto("/?open=nobody-answers");
  await expect(
    annotator.getByRole("button", { name: "Open PDFs" }),
  ).toBeVisible();
  // Past a repeat of the request, so it has been asked and turned down more than once.
  await annotator.waitForTimeout(1_500);
  await expect(annotator.locator(TAB)).toHaveCount(0);
});

async function pdfBytes() {
  const document = await PDFDocument.create();
  document.addPage([300, 300]).drawText("From the library", {
    size: 18,
    x: 20,
    y: 150,
  });
  return document.save();
}

function fileBytes(page: Page) {
  return page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    const file = await (await root.getFileHandle(name)).getFile();
    return Array.from(new Uint8Array(await file.arrayBuffer()));
  }, NAME);
}

async function drawStroke(page: Page) {
  await page.getByRole("button", { name: "Pen 1", exact: true }).click();
  const box = await page
    .locator(".pdfdocumenteditor-page")
    .first()
    .boundingBox();
  if (!box) {
    throw new Error("no page to draw on");
  }

  const y = box.y + box.height * 0.3;
  await page.mouse.move(box.x + box.width * 0.2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, y + 40, { steps: 20 });
  await page.mouse.up();
}
