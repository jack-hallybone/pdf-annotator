import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";

// Measured on the built artifact, because the dev server rewrites module URLs, injects its own client and sets headers GitHub Pages never sends.

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const rendererOut = fileURLToPath(new URL("../dist/", import.meta.url));
// deploy.yml builds for the Pages sub-path in BASE_PATH, as vite.config.ts reads it, so this serves and opens the build under it too.
const BASE = process.env.BASE_PATH ?? "";

// The filenames are named rather than globbed, so dropping a warm-up fails here; the directory is read off the build, whose digest changes with pdfjs-dist.
const pdfjsDir = readdirSync(rendererOut).filter((entry) =>
  /^pdfjs-[0-9a-f]{12}$/.test(entry),
);
if (pdfjsDir.length !== 1) {
  throw new Error(
    `expected exactly one pdfjs-<digest> directory in dist, found ` +
      `${pdfjsDir.length}: ${pdfjsDir.join(", ") || "none"}`,
  );
}
const WARMED_WASM = ["openjpeg.wasm", "jbig2.wasm", "qcms_bg.wasm"].map(
  (file) => `${BASE}/${pdfjsDir[0]}/wasm/${file}`,
);

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".ico": "image/x-icon",
  ".js": "text/javascript",
  ".json": "application/json",
  ".mjs": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
};

let server: Server;
let origin: string;
const serverHits = new Map<string, number>();

test.beforeAll(async () => {
  test.setTimeout(300_000);

  // Always, never "only if dist is missing": an assertion about the shipped file is worth nothing if an older source tree left that file behind.
  execFileSync("npm", ["run", "build"], {
    cwd: projectRoot,
    stdio: "inherit",
  });

  server = createServer((request, response) => {
    void serve(request.url ?? "/").then(({ status, type, body }) => {
      response.writeHead(status, { "Content-Type": type });
      response.end(body);
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  if (typeof address === "string" || address === null) {
    throw new Error("static server did not bind a port");
  }
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (!server) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

async function serve(url: string) {
  const requested = new URL(url, "http://localhost");
  const path = decodeURIComponent(requested.pathname);
  serverHits.set(
    `${path}${requested.search}`,
    (serverHits.get(`${path}${requested.search}`) ?? 0) + 1,
  );

  const local = path.startsWith(`${BASE}/`) ? path.slice(BASE.length) : path;
  const file = join(
    rendererOut,
    normalize(local.endsWith("/") ? `${local}index.html` : local),
  );
  if (!file.startsWith(rendererOut.replace(/\/$/, "") + sep)) {
    return { status: 403, type: "text/plain", body: "forbidden" };
  }

  try {
    return {
      status: 200,
      type: CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
      body: await readFile(file),
    };
  } catch {
    return { status: 404, type: "text/plain", body: "not found" };
  }
}

function stampedHits(path: string) {
  let total = 0;
  for (const [url, count] of serverHits) {
    if (url.startsWith(`${path}?`)) {
      total += count;
    }
  }
  return total;
}

test("the built app loads with a silent console and fetches each asset once", async ({
  page,
}) => {
  const consoleMessages: string[] = [];
  const pageErrors: string[] = [];
  const pageRequests = new Map<string, number>();
  serverHits.clear();

  page.on("console", (message) =>
    consoleMessages.push(`[${message.type()}] ${message.text()}`),
  );
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    pageRequests.set(path, (pageRequests.get(path) ?? 0) + 1);
  });

  await page.goto(`${origin}${BASE}/`, { waitUntil: "load" });
  await expect(page.locator(".browserapp-home-card")).toBeVisible();

  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        void navigator.serviceWorker.ready.then(() => resolve());
        setTimeout(
          () => reject(new Error("no service worker activated")),
          20_000,
        );
      }),
  );

  // The warm-up runs on an idle callback with a 600 ms timeout and Chromium reports an unused preload a few seconds after load.
  await page.waitForTimeout(5_000);

  // A page that never loaded would satisfy every assertion below by doing nothing.
  expect(
    [...serverHits.values()].reduce((total, count) => total + count, 0),
  ).toBeGreaterThan(5);

  expect(pageErrors).toEqual([]);
  expect(consoleMessages).toEqual([]);

  // The warm-up has been dropped, so only the worker's install should ask for these. The stamped count is asserted as 0 rather than deleted: these files are content-hashed by directory, so nothing may file them under a query key again.
  for (const asset of WARMED_WASM) {
    expect(
      pageRequests.get(asset),
      `${asset} should not be requested by the page — the worker precaches it, ` +
        "and warming it here is the 443 kB double download that was removed",
    ).toBeUndefined();
    expect(
      serverHits.get(asset),
      `${asset} should cross the network exactly once, for the worker's precache`,
    ).toBe(1);
    expect(
      stampedHits(asset),
      `${asset} should have no ?v=<stamp> copy: its identity is in its directory`,
    ).toBe(0);
  }
});

// The document view is a chunk of its own, and the browser answers every later import of an address that once failed with the same failure, so the retry has to work on the built chunk's real address, not only on the dev server's.
test("a document view chunk that fails to arrive once is fetched again, and the document opens", async ({
  page,
}) => {
  let aborted = 0;
  await page.route(
    /\/assets\/TabbedAppDocument-[^/?]+\.js$/u,
    async (route) => {
      if (aborted === 0) {
        aborted += 1;
        await route.abort("aborted");
        return;
      }
      await route.continue();
    },
  );
  await page.goto(`${origin}${BASE}/`);
  await page
    .locator('input[type="file"].tabbedapp-hidden-input')
    .setInputFiles({
      name: "linked.pdf",
      mimeType: "application/pdf",
      buffer: await linkedPdf(),
    });

  await expect(
    page.locator(".pdfdocumenteditor-page canvas").first(),
  ).toBeVisible();
  await expect(page.getByText("This document failed to load.")).toHaveCount(0);
  expect(aborted).toBe(1);
});

// Enter on a link opens its confirmation dialog, and the same key held down goes on repeating into whatever the dialog focuses. On the built artifact because in development StrictMode runs the dialog's focus trap a second time, which leaves focus on its first button whichever one the dialog asked for.
test("holding Enter on a link opens its dialog, never the link", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const opened: string[] = [];
    (window as unknown as { __opened: string[] }).__opened = opened;
    window.open = (url) => {
      opened.push(String(url));
      return null;
    };
  });
  await page.goto(`${origin}${BASE}/`);
  await page
    .locator('input[type="file"].tabbedapp-hidden-input')
    .setInputFiles({
      name: "linked.pdf",
      mimeType: "application/pdf",
      buffer: await linkedPdf(),
    });
  const dialog = page.locator(".external-link-dialog");

  await page.locator(".pdfdocumenteditor-external-link").first().focus();
  await page.keyboard.down("Enter");
  await expect(dialog.locator(":focus")).toHaveCount(1);
  // A second keydown before the keyup is what Playwright sends as a key repeat.
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");

  await expect(dialog).toBeHidden();
  expect(
    await page.evaluate(
      () => (window as unknown as { __opened: string[] }).__opened,
    ),
  ).toEqual([]);
});

async function linkedPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  page.node.set(
    PDFName.of("Annots"),
    doc.context.obj([
      doc.context.obj({
        Type: "Annot",
        Subtype: "Link",
        Rect: [20, 200, 280, 280],
        Border: [0, 0, 0],
        A: {
          Type: "Action",
          S: "URI",
          URI: PDFString.of("https://example.com/held-enter"),
        },
      }),
    ]),
  );
  return Buffer.from(await doc.save());
}
