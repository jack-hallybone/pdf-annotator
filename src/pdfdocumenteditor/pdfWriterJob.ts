// The message format between the main thread and the save worker (pdfWriter.worker.ts), and the one function either side runs on it. Kept free of DOM and worker globals so the worker, the in-thread fallback and the tests all run exactly this.
import {
  PdfAnnotationIntegrityError,
  UnsupportedAnnotationTextError,
  writeAnnotatedPdf,
  type WrittenAnnotationSources,
} from "./pdfWriter";
import { PdfProtectionSanitizationError } from "./pdfPageOperations";
import { underlineHighlightsForPrint } from "./printHighlights";
import type { PdfAnnotation } from "./types";

// The serialisable part of writeAnnotatedPdf's options: its two callbacks cannot cross a thread, so their counts come back in the result instead.
export type PdfWriteJobOptions = {
  removeAllAnnotations?: boolean;
  removeUnmatchedSupportedAnnotations?: boolean;
  replaceAnnotationSourceIds?: string[];
  replacePageIndexes?: number[];
};

export type PdfWriteJob = {
  type: "pdf-write";
  bytes: Uint8Array;
  annotations: PdfAnnotation[];
  options: PdfWriteJobOptions;
};

export type PdfWriteJobResult =
  | {
      ok: true;
      bytes: Uint8Array;
      sources: WrittenAnnotationSources;
      malformedExistingAnnotations: number;
      unwritablePageIndexes: number;
    }
  | { ok: false; error: SerializedWriteError };

type SerializedWriteError = {
  name: string;
  message: string;
  // UnsupportedAnnotationTextError's own fields, which the editor reads to point at the annotation.
  details?: ConstructorParameters<typeof UnsupportedAnnotationTextError>[0];
};

// The bytes about to be printed, with each highlight given an underline that a black-and-white printer keeps.
export type PdfPrintHighlightsJob = {
  type: "print-highlights";
  bytes: Uint8Array;
};

export type PdfPrintHighlightsJobResult =
  | { ok: true; bytes: Uint8Array; underlined: number }
  | { ok: false; error: SerializedWriteError };

export type PdfWorkerJob = PdfWriteJob | PdfPrintHighlightsJob;
export type PdfWorkerJobResult =
  PdfWriteJobResult | PdfPrintHighlightsJobResult;

export function runPdfWorkerJob(
  job: PdfPrintHighlightsJob,
): Promise<PdfPrintHighlightsJobResult>;
export function runPdfWorkerJob(job: PdfWriteJob): Promise<PdfWriteJobResult>;
export function runPdfWorkerJob(job: PdfWorkerJob): Promise<PdfWorkerJobResult>;
export function runPdfWorkerJob(
  job: PdfWorkerJob,
): Promise<PdfWorkerJobResult> {
  return job.type === "print-highlights"
    ? runPrintHighlightsJob(job)
    : runPdfWriteJob(job);
}

async function runPrintHighlightsJob(
  job: PdfPrintHighlightsJob,
): Promise<PdfPrintHighlightsJobResult> {
  try {
    return { ok: true, ...(await underlineHighlightsForPrint(job.bytes)) };
  } catch (error) {
    return { ok: false, error: serializeWriteError(error) };
  }
}

export async function runPdfWriteJob(
  job: PdfWriteJob,
): Promise<PdfWriteJobResult> {
  let malformedExistingAnnotations = 0;
  let unwritablePageIndexes = 0;
  try {
    const written = await writeAnnotatedPdf(job.bytes, job.annotations, {
      ...job.options,
      onMalformedExistingAnnotations: (count) => {
        malformedExistingAnnotations += count;
      },
      onUnwritablePageIndex: (count) => {
        unwritablePageIndexes += count;
      },
    });
    return {
      ok: true,
      bytes: written.bytes,
      sources: written.sources,
      malformedExistingAnnotations,
      unwritablePageIndexes,
    };
  } catch (error) {
    return { ok: false, error: serializeWriteError(error) };
  }
}

function serializeWriteError(error: unknown): SerializedWriteError {
  if (error instanceof UnsupportedAnnotationTextError) {
    return {
      name: error.name,
      message: error.message,
      details: {
        annotationId: error.annotationId,
        annotationKind: error.annotationKind,
        characters: error.characters,
        pageIndex: error.pageIndex,
      },
    };
  }
  if (error instanceof Error) {
    return { name: error.name, message: error.message };
  }
  return { name: "Error", message: "Could not prepare this PDF for saving." };
}

// The same error classes the in-thread writer throws, so every caller's instanceof checks and user-facing messages behave as before.
export function deserializeWriteError(error: SerializedWriteError): Error {
  switch (error.name) {
    case "UnsupportedAnnotationTextError":
      if (error.details) {
        return new UnsupportedAnnotationTextError(error.details);
      }
      break;
    case "PdfAnnotationIntegrityError":
      return new PdfAnnotationIntegrityError(error.message);
    case "PdfProtectionSanitizationError":
      return new PdfProtectionSanitizationError(error.message);
  }
  const plain = new Error(error.message);
  plain.name = error.name;
  return plain;
}
