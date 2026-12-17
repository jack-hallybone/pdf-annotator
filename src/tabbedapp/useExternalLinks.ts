import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { PdfExternalLinkOpener } from "../pdfdocumenteditor";
import { safePdfExternalUrl } from "../pdfdocumenteditor/pdfLinks";
import type { ShowNoticeOptions } from "./useTabbedAppNotices";

export type PendingExternalLink = {
  // Never the raw PDF url: this is sanitized, and is the same string both the dialog renders and openExternalLink opens.
  url: string;
};

type ExternalLinksParams = {
  onOpenExternalLink?: PdfExternalLinkOpener;
  fileName: string;
  sourceIdRef: RefObject<string>;
  showNotice: (message: string, options?: ShowNoticeOptions) => void;
};

type ExternalLinksApi = {
  pendingExternalLink: PendingExternalLink | null;
  cancelButtonRef: RefObject<HTMLButtonElement | null>;
  requestExternalLink: (url: string) => void;
  confirmExternalLink: () => void;
  cancelExternalLink: () => void;
  // Clears the confirmation dialog.
  reset: () => void;
};

// A PDF-embedded link is never opened silently: every one is confirmed, with the address it will open shown. There is no "always allow" for a site or address - a confirmation that is sometimes skipped is one the reader cannot rely on.
export function useExternalLinks({
  onOpenExternalLink,
  fileName,
  sourceIdRef,
  showNotice,
}: ExternalLinksParams): ExternalLinksApi {
  const [pendingExternalLink, setPendingExternalLink] =
    useState<PendingExternalLink | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);

  const openExternalLink = useCallback(
    async (url: string) => {
      // Re-checked at the point that calls window.open: the guarantee that no javascript: or data: URL is ever opened belongs here, not upstream.
      const safeUrl = safePdfExternalUrl(url);
      if (!safeUrl) {
        showNotice(
          "This link uses an unsupported address and was not opened.",
          {
            tone: "warning",
          },
        );
        return;
      }

      try {
        if (onOpenExternalLink) {
          await onOpenExternalLink(safeUrl, {
            fileName,
            sourceId: sourceIdRef.current,
          });
          return;
        }

        openExternalLinkInNewTab(safeUrl);
      } catch {
        showNotice("Could not open this link.", { tone: "danger" });
      }
    },
    [onOpenExternalLink, fileName, sourceIdRef, showNotice],
  );

  const requestExternalLink = useCallback((url: string) => {
    const link = externalLinkRequest(url);
    if (!link) {
      return;
    }

    setPendingExternalLink(link);
  }, []);

  const cancelExternalLink = useCallback(() => {
    setPendingExternalLink(null);
  }, []);

  // The link the dialog shows now, read by confirm so it needn't depend on the state (a stale closure would confirm the wrong link). Not read inside a state updater: React may run an updater twice, and the link would open twice.
  const pendingExternalLinkRef = useRef<PendingExternalLink | null>(null);
  pendingExternalLinkRef.current = pendingExternalLink;

  const confirmExternalLink = useCallback(() => {
    const link = pendingExternalLinkRef.current;
    pendingExternalLinkRef.current = null;
    setPendingExternalLink(null);
    if (link) {
      void openExternalLink(link.url);
    }
  }, [openExternalLink]);

  const reset = useCallback(() => {
    setPendingExternalLink(null);
  }, []);

  // While the dialog is open, focus Cancel and let Escape dismiss. Never Open: Enter on a link opens this dialog, and that key held down repeats into whatever it focuses.
  useEffect(() => {
    if (!pendingExternalLink) {
      return;
    }

    cancelButtonRef.current?.focus({ preventScroll: true });

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setPendingExternalLink(null);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [pendingExternalLink]);

  return {
    pendingExternalLink,
    cancelButtonRef,
    requestExternalLink,
    confirmExternalLink,
    cancelExternalLink,
    reset,
  };
}

// Null for anything outside the allowlist, so a link that would be refused never reaches the dialog.
function externalLinkRequest(url: string): PendingExternalLink | null {
  const safeUrl = safePdfExternalUrl(url);
  if (!safeUrl) {
    return null;
  }

  return { url: safeUrl };
}

function openExternalLinkInNewTab(url: string) {
  const openedWindow = window.open(url, "_blank", "noopener,noreferrer");
  if (!openedWindow) {
    return;
  }

  try {
    openedWindow.opener = null;
  } catch {
    // A fallback: `noopener` is already in the feature string.
  }
}
