import { runPdfWorkerJob, type PdfWorkerJob } from "./pdfWriterJob";

self.addEventListener("message", async (event: MessageEvent<PdfWorkerJob>) => {
  const result = await runPdfWorkerJob(event.data);
  // The output's buffer moves rather than being copied: this worker ends as soon as it has answered.
  self.postMessage(result, {
    transfer: result.ok ? [result.bytes.buffer as ArrayBuffer] : [],
  });
});
