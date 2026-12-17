// Saving a large file means parsing and re-serialising every object in it with pdf-lib, which takes seconds to tens of seconds for pages of handwriting. Run on the main thread, that froze the whole window for the duration, and long enough that the shell's busy watchdog gave up and unlocked the controls mid-save. Here the same writeAnnotatedPdf runs in a worker of its own, so the window stays responsive and the save simply takes the time it takes.
import type { WrittenAnnotationSources } from "./pdfWriter";
import {
  deserializeWriteError,
  runPdfWorkerJob,
  type PdfPrintHighlightsJob,
  type PdfPrintHighlightsJobResult,
  type PdfWorkerJob,
  type PdfWorkerJobResult,
  type PdfWriteJob,
  type PdfWriteJobOptions,
  type PdfWriteJobResult,
} from "./pdfWriterJob";
import type { PdfAnnotation } from "./types";

export type OffThreadWriteOptions = {
  removeAllAnnotations?: boolean;
  removeUnmatchedSupportedAnnotations?: boolean;
  replaceAnnotationSourceIds?: Iterable<string>;
  replacePageIndexes?: Iterable<number>;
  onMalformedExistingAnnotations?: (count: number) => void;
  onUnwritablePageIndex?: (count: number) => void;
};

export async function writeAnnotatedPdfOffThread(
  bytes: Uint8Array,
  annotations: PdfAnnotation[],
  options: OffThreadWriteOptions = {},
): Promise<{ bytes: Uint8Array; sources: WrittenAnnotationSources }> {
  const jobOptions: PdfWriteJobOptions = {
    removeAllAnnotations: options.removeAllAnnotations,
    removeUnmatchedSupportedAnnotations:
      options.removeUnmatchedSupportedAnnotations,
    replaceAnnotationSourceIds: options.replaceAnnotationSourceIds
      ? Array.from(options.replaceAnnotationSourceIds)
      : undefined,
    replacePageIndexes: options.replacePageIndexes
      ? Array.from(options.replacePageIndexes)
      : undefined,
  };
  const result = await runInWorker({
    type: "pdf-write",
    bytes,
    annotations,
    options: jobOptions,
  });

  if (!result.ok) {
    throw deserializeWriteError(result.error);
  }
  // Reported in the same order the in-thread writer would have: malformed existing annotations are found before any annotation is written.
  if (result.malformedExistingAnnotations > 0) {
    options.onMalformedExistingAnnotations?.(
      result.malformedExistingAnnotations,
    );
  }
  if (result.unwritablePageIndexes > 0) {
    options.onUnwritablePageIndex?.(result.unwritablePageIndexes);
  }
  return { bytes: result.bytes, sources: result.sources };
}

export async function writePdfAnnotationsOffThread(
  bytes: Uint8Array,
  annotations: PdfAnnotation[],
  options: OffThreadWriteOptions = {},
) {
  return (await writeAnnotatedPdfOffThread(bytes, annotations, options)).bytes;
}

// The bytes about to be printed with every highlight underlined, so a black-and-white printer keeps them; the same bytes back when there is no highlight to underline.
export async function underlineHighlightsForPrintOffThread(bytes: Uint8Array) {
  const result = await runInWorker({ type: "print-highlights", bytes });
  if (!result.ok) {
    throw deserializeWriteError(result.error);
  }
  return result.bytes;
}

// One worker per write, ended once it answers: nothing of one document's file stays in memory after its save, and no state carries between documents.
function runInWorker(job: PdfWriteJob): Promise<PdfWriteJobResult>;
function runInWorker(
  job: PdfPrintHighlightsJob,
): Promise<PdfPrintHighlightsJobResult>;
function runInWorker(job: PdfWorkerJob): Promise<PdfWorkerJobResult> {
  if (typeof Worker === "undefined") {
    return runPdfWorkerJob(job);
  }

  return new Promise<PdfWorkerJobResult>((resolve) => {
    let worker: Worker | undefined;
    let settled = false;
    const settle = (result: PdfWorkerJobResult) => {
      if (settled) {
        return;
      }
      settled = true;
      worker?.terminate();
      resolve(result);
    };
    // Not retried on the main thread: a worker that died mid-write most likely ran out of memory, and the same write here would take every open document down with it. The save fails with a notice instead and the reader's work stays in the tab.
    const fail = () =>
      settle({
        ok: false,
        error: {
          name: "Error",
          message:
            "The save could not finish in the background. Your changes are still here; try again, or use Save As.",
        },
      });

    try {
      worker = new Worker(new URL("./pdfWriter.worker.ts", import.meta.url), {
        type: "module",
      });
    } catch {
      fail();
      return;
    }
    worker.addEventListener(
      "message",
      (event: MessageEvent<PdfWorkerJobResult>) => settle(event.data),
    );
    worker.addEventListener("error", fail);
    worker.addEventListener("messageerror", fail);
    worker.postMessage(job);
  });
}
