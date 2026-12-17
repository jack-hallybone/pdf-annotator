import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { inflateSync } from "node:zlib";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFString,
  rgb,
} from "pdf-lib";

const PAGE_COUNT = 20;
const HIDDEN_FILE_INPUT = 'input[type="file"].tabbedapp-hidden-input';

// Headless Chromium ships no PDF viewer at all - upstream, not this app's bug (chromium.org/p/chromium/issues/detail?id=40295057, and the same is tracked against Playwright itself at microsoft/playwright#3365 and #20771). Loading a PDF into a frame there resolves as a download (net::ERR_ABORTED on the frame's own navigation, a `download` event on the page) instead of rendering, so `frame.load` never fires and this test would only ever exercise browserPrintTarget.ts's 4-second STALLED-frame fallback - never the fast path it exists to prove. Headed Chromium has the real PDF viewer (chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/…, confirmed by instrumenting this test's frame navigations before this override was added), which is what every real user's browser runs too. compose.yaml runs this suite under `xvfb-run` for exactly this one file's sake.
test.use({ headless: false });

async function multiPageFixture() {
  const doc = await PDFDocument.create();
  for (let index = 0; index < PAGE_COUNT; index += 1) {
    const page = doc.addPage([595, 842]);
    page.drawRectangle({
      color: rgb(0.2, 0.2, 0.6),
      height: 762,
      width: 515,
      x: 40,
      y: 40,
    });
  }
  const directory = await mkdtemp(join(tmpdir(), "pdfdocumenteditor-print-"));
  const path = join(directory, "twenty-pages.pdf");
  await writeFile(path, await doc.save());
  return path;
}

// window.print() is a modal, OS-level dialog in a real browser; stubbing it out (via a binding, since the app calls it on the printable iframe's own window, a separate context from the page's) keeps this deterministic and isolates what this test actually guards: the app resolving the print operation rather than hanging on it.
test("printing bakes the PDF into a frame and resolves without leaving the app busy", async ({
  page,
}) => {
  let printCalls = 0;
  await page.exposeFunction("__reportPrint", () => {
    printCalls += 1;
  });
  await page.addInitScript(() => {
    window.print = () => {
      (window as unknown as { __reportPrint: () => void }).__reportPrint();
    };
  });

  await page.goto("/");
  await page.locator(HIDDEN_FILE_INPUT).setInputFiles(await multiPageFixture());
  await expect(page.locator("canvas").first()).toBeVisible();

  const printButton = page.getByRole("button", {
    exact: true,
    name: "Print",
  });
  await expect(printButton).toBeEnabled();
  await printButton.click();

  // Comfortably inside the app's own 4-second stalled-frame fallback: this must resolve on the fast path, not need the safety net to save it.
  await expect
    .poll(() => printCalls, {
      message: "the printable frame never called print()",
      timeout: 2_000,
    })
    .toBeGreaterThan(0);

  // beginBusyOperation()/finishBusyOperation() gate this same button: if the print operation's promise never settled, it would stay disabled forever.
  await expect(printButton).toBeEnabled({ timeout: 2_000 });
});

// A pale highlight is lost on a black-and-white printer, so a printed highlight gets a dark underline in its own colour unless the reader turns that off under Print options. The bytes handed to the print frame are caught on their way to it.
test("a printed highlight is underlined by default, and not once that is turned off", async ({
  page,
}) => {
  const printed = await catchPrintedPdfs(page);
  await page.goto("/");
  await page.locator(HIDDEN_FILE_INPUT).setInputFiles(await highlightFixture());
  await expect(page.locator("canvas").first()).toBeVisible();

  await page.getByRole("button", { exact: true, name: "Print" }).click();
  await expect.poll(() => printed.length).toBe(1);
  expect(await highlightAppearance(printed[0])).toContain("/Line gs");

  await page.getByRole("button", { name: "Print options" }).click();
  const underline = page.getByRole("checkbox", {
    name: /Underline highlights/,
  });
  await expect(underline).toBeChecked();
  await underline.uncheck();
  await page
    .getByRole("group", { name: "Print options" })
    .getByRole("button", { name: "Print" })
    .click();
  await expect(page.getByRole("group", { name: "Print options" })).toBeHidden();
  await expect.poll(() => printed.length).toBe(2);
  expect(await highlightAppearance(printed[1])).not.toContain("/Line gs");

  // The choice holds for the next look at the options.
  await page.getByRole("button", { name: "Print options" }).click();
  await expect(underline).not.toBeChecked();
});

async function catchPrintedPdfs(page: Page) {
  const printed: Buffer[] = [];
  await page.exposeFunction("__reportPrintedPdf", (base64: string) => {
    printed.push(Buffer.from(base64, "base64"));
  });
  await page.addInitScript(() => {
    window.print = () => {};
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (object: Blob | MediaSource) => {
      if (object instanceof Blob && object.type === "application/pdf") {
        void object.arrayBuffer().then((buffer) => {
          let binary = "";
          for (const byte of new Uint8Array(buffer)) {
            binary += String.fromCharCode(byte);
          }
          (
            window as unknown as { __reportPrintedPdf: (data: string) => void }
          ).__reportPrintedPdf(btoa(binary));
        });
      }
      return create(object);
    };
  });
  return printed;
}

async function highlightAppearance(bytes: Buffer) {
  const doc = await PDFDocument.load(bytes);
  const annots = doc.getPage(0).node.lookup(PDFName.of("Annots"), PDFArray);
  const annotation = doc.context.lookup(annots.get(0) as PDFRef, PDFDict);
  // The fixture's own highlight has no appearance of its own; a print that leaves it alone leaves it without one.
  const ap = annotation.lookupMaybe(PDFName.of("AP"), PDFDict);
  if (!ap) {
    return "";
  }
  const stream = doc.context.lookup(ap.get(PDFName.of("N"))) as PDFRawStream;
  const contents = stream.getContents();
  return Buffer.from(
    stream.dict.get(PDFName.of("Filter")) ? inflateSync(contents) : contents,
  ).toString("latin1");
}

async function highlightFixture() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 300]);
  page.drawText("Highlighted words", { size: 18, x: 40, y: 200 });
  const annotation = doc.context.obj({
    Type: "Annot",
    Subtype: "Highlight",
    C: [1, 0.9, 0.2],
    CA: 0.4,
    Contents: PDFString.of(""),
    F: 4,
    QuadPoints: [38, 220, 200, 220, 38, 196, 200, 196],
    Rect: [38, 196, 200, 220],
  });
  page.node.set(
    PDFName.of("Annots"),
    doc.context.obj([doc.context.register(annotation)]),
  );
  const directory = await mkdtemp(join(tmpdir(), "pdfdocumenteditor-print-"));
  const path = join(directory, "highlighted.pdf");
  await writeFile(path, await doc.save());
  return path;
}
