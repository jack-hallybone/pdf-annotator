import { useCallback, useEffect, useRef, useState } from "react";
import { AppWindow } from "lucide-react";
// From its own module, not the tabbedapp barrel: the barrel also exports TabbedAppDocument, and a static path to it here would defeat the shell's own lazy import.
import { TabbedAppShell } from "../tabbedapp/TabbedAppShell";
import type {
  TabbedAppOpenDocumentSummary,
  TabbedAppShellHandle,
} from "../tabbedapp";
import { BrowserHome } from "./BrowserHome";
import {
  browserFileAdapter,
  browserFileHandlesToHostDocuments,
} from "./browserFileAdapter";
import { registerBrowserServiceWorker, setPwaFileLaunchHandler } from "./pwa";
import { isBrowserAppFramed } from "./frameGuard";
import { PRODUCT_NAME } from "../productName";
import "./styles.css";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{
    outcome: "accepted" | "dismissed";
    platform: string;
  }>;
};

export function BrowserShell() {
  return isBrowserAppFramed() ? (
    <FramedBrowserAppBlock />
  ) : (
    <BrowserShellInner />
  );
}

function FramedBrowserAppBlock() {
  return (
    <main className="browserapp-frame-block">
      <section className="panel raised browserapp-frame-block-card">
        <h1>{PRODUCT_NAME} cannot run inside another page.</h1>
        <p>Open it directly to use local PDF files safely.</p>
      </section>
    </main>
  );
}

function BrowserShellInner() {
  const shellRef = useRef<TabbedAppShellHandle>(null);
  const [documents, setDocuments] = useState<TabbedAppOpenDocumentSummary[]>(
    [],
  );
  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [installedAsApp, setInstalledAsApp] = useState(isPwaDisplayMode);

  useEffect(() => registerBrowserServiceWorker(), []);

  useEffect(() => {
    const standaloneMedia = window.matchMedia("(display-mode: standalone)");
    const updateInstalledState = () => setInstalledAsApp(isPwaDisplayMode());

    updateInstalledState();
    standaloneMedia.addEventListener("change", updateInstalledState);
    return () =>
      standaloneMedia.removeEventListener("change", updateInstalledState);
  }, []);

  useEffect(() => {
    function handleBeforeInstallPrompt(event: Event) {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    }

    function handleAppInstalled() {
      setInstallPrompt(null);
      setInstalledAsApp(true);
    }

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);
    return () => {
      window.removeEventListener(
        "beforeinstallprompt",
        handleBeforeInstallPrompt,
      );
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  useEffect(
    () =>
      setPwaFileLaunchHandler(async (handles) => {
        try {
          const launchedDocuments =
            await browserFileHandlesToHostDocuments(handles);
          shellRef.current?.openDocuments(launchedDocuments);
          // A file the launch carried but that could not be read used to be dropped without a word.
          const missed = handles.length - launchedDocuments.length;
          if (missed > 0) {
            shellRef.current?.showNotice(
              missed === 1
                ? "1 of the files you opened could not be read."
                : `${missed} of the ${handles.length} files you opened could not be read.`,
              { tone: "warning" },
            );
          }
        } catch {
          shellRef.current?.showNotice("Could not open this file.", {
            tone: "danger",
          });
        }
      }),
    [],
  );

  useEffect(() => {
    if (!documents.some((document) => document.hasUnsavedChanges)) {
      return;
    }

    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [documents]);

  const installApp = useCallback(async () => {
    const prompt = installPrompt;
    if (!prompt) {
      return;
    }

    setInstallPrompt(null);
    await prompt.prompt();
    await prompt.userChoice.catch(() => undefined);
  }, [installPrompt]);

  return (
    <TabbedAppShell
      fileAdapter={browserFileAdapter}
      newTabMenuActions={installedAsApp ? NEW_WINDOW_ACTIONS : undefined}
      onDocumentsChange={setDocuments}
      ref={shellRef}
      renderHome={(props) => (
        <BrowserHome
          {...props}
          canHandlePdfLaunches={canHandlePwaFileLaunches()}
          installedAsApp={installedAsApp}
          onInstall={installPrompt && !installedAsApp ? installApp : undefined}
        />
      )}
    />
  );
}

// Only in the installed app: a browser tab already has the browser's own New window. Files opened from File Explorer still go to the window already open (launch_handler focus-existing), so a second window is something the reader asks for, here.
const NEW_WINDOW_ACTIONS = [
  {
    label: "New window",
    // An in-scope window.open from an app window opens another window of the app, not a browser tab.
    onSelect: () => {
      window.open(import.meta.env.BASE_URL, "_blank", "noopener");
    },
    renderIcon: (size: number) => <AppWindow size={size} />,
  },
];

function isPwaDisplayMode() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: window-controls-overlay)").matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
  );
}

function canHandlePwaFileLaunches() {
  return "launchQueue" in window;
}
