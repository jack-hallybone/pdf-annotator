/** How the core reports something to its host: it raises notices and never renders them. */
export type PdfDocumentEditorNoticeTone = "danger" | "warning" | "success";

export type PdfDocumentEditorNoticeOptions = {
  /** Milliseconds before the notice removes itself; `null` means never. */
  durationMs?: number | null;
  tone?: PdfDocumentEditorNoticeTone;
  /** A notice raised with the same key replaces this one rather than stacking beside it: one operation, one notice, however its outcome changes. */
  key?: string;
};

export type PdfDocumentEditorNoticeReporter = (
  message: string,
  options?: PdfDocumentEditorNoticeOptions,
) => void;
