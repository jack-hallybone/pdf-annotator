// Order matters: the chrome sheet overrides the document editor sheet's tokens.
import "../pdfdocumenteditor/styles.css";
import "./styles.css";
import {
  Fragment,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  forwardRef,
  lazy,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  Suspense,
} from "react";
import { useEventCallback } from "../useEventCallback";
import type {
  ChangeEvent as ReactChangeEvent,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  RefCallback,
} from "react";
import {
  ChevronDown,
  ChevronsRight,
  Copy,
  Download,
  File,
  FileText,
  FolderOpen,
  Home,
  Layers,
  PanelsLeftBottom,
  Pencil,
  Ruler,
  Plus,
  Printer,
  Save,
  Columns2,
  Rows2,
  SaveAll,
  SavePlus,
  X,
} from "lucide-react";
import type { TabbedAppHostAdapter, TabbedAppHostDocument } from "./fileHost";
import { useTabDragReorder } from "./useTabDragReorder";
import { displayableFileName, pdfFileNameFromStem } from "../fileNames";
import { PRODUCT_NAME } from "../productName";
import { useLatestRef } from "../useLatestRef";
// Never src/pdfdocumenteditor's barrel for a value: it re-exports PdfDocumentEditor, and this shell is in the initial chunk.
import { attachPdfSourceId } from "../pdfdocumenteditor/host";
import { useRenderLatestRef } from "../pdfdocumenteditor/useRenderLatestRef";
import { useSplitResizer } from "../pdfdocumenteditor/useSplitResizer";
import { TabbedAppNoticeStack } from "./components/TabbedAppNotices";
import {
  useTabbedAppNotices,
  type ShowNoticeOptions,
} from "./useTabbedAppNotices";
import { useFocusTrap } from "./useFocusTrap";
import { DocumentPaneErrorBoundary } from "./DocumentPaneErrorBoundary";
import { PageSizeDialog } from "./components/PageSizeDialog";
import { pageSizeToPoints, type PageSizeMm } from "../pageSizes";
import { composeTabbedAppSession } from "./tabbedAppSession";

// The document view is its own chunk, fetched the first time a document opens. That fetch can fail: an OS launch that hands the app several files at once reaches a window still fetching it, and Chrome stops the window's loads in flight as it hands each file over. One failed fetch used to break every tab opened after it until a reload, because the browser remembers a module that failed and answers each later import of that address with the same failure. So the chunk is fetched as soon as the shell is idle, before any document needs it, and a failed fetch is tried again at the address with a query added, which the browser treats as a new module.
const DOCUMENT_VIEW_RETRY_DELAYS_MS = [250, 1_000, 3_000];
type DocumentViewModule = typeof import("./TabbedAppDocument");
let documentViewModule: Promise<DocumentViewModule> | null = null;

// The browser names the address that failed in its error message, for example "Failed to fetch dynamically imported module: https://…/TabbedAppDocument-abc123.js".
function failedModuleUrl(error: unknown) {
  const match = /(https?:\/\/\S+?\.(?:js|mjs|ts|tsx))(?:\?\S*)?$/u.exec(
    error instanceof Error ? error.message : String(error),
  );
  if (!match) {
    return null;
  }
  // Only ever one of this app's own chunks: the import must not hang on what an error message happens to say.
  try {
    return new URL(match[1]).origin === location.origin ? match[1] : null;
  } catch {
    return null;
  }
}

function loadDocumentView() {
  documentViewModule ??= (async () => {
    let retryUrl: string | null = null;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return retryUrl
          ? ((await import(
              /* @vite-ignore */ `${retryUrl}?retry=${attempt}`
            )) as DocumentViewModule)
          : await import("./TabbedAppDocument");
      } catch (error) {
        const delay = DOCUMENT_VIEW_RETRY_DELAYS_MS[attempt];
        retryUrl = failedModuleUrl(error) ?? retryUrl;
        if (delay === undefined || !retryUrl) {
          // The next document to open starts over rather than inheriting this failure.
          documentViewModule = null;
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  })();
  return documentViewModule;
}

const TabbedAppDocument = lazy(async () => ({
  default: (await loadDocumentView()).TabbedAppDocument,
}));
import type {
  TabbedAppDocumentHandle,
  TabbedAppDocumentProps,
  SensitiveTabbedAppDocumentSession,
} from "./TabbedAppDocument";
import type {
  PdfDocumentEditorHostCapabilities,
  PdfSaveTargetChange,
  PdfSaveWithResult,
  SplitAxis,
} from "../pdfdocumenteditor";
import type {
  DocumentBusyOperation,
  PdfAnnotation,
  PdfDocumentEditorSourceInput,
  PdfDocumentEditorSource,
} from "../pdfdocumenteditor";
// Geometry only; createPdfTemplate is imported on demand, to keep out pdf-lib.
import { CORNELL_CONTENT_BOUNDS } from "../pdfTemplateGeometry";
import type { PdfTemplateKind } from "../pdfTemplateGeometry";
import { warmPdfRuntimeCaches } from "../pdfRuntime";

// A document that reports itself busy (loading, saving, a proactive mark on the way in - see markDocumentsEnteringViewBusy) and then never reports back would otherwise lock the shell for good: shellLocked never clears, so every command below keeps bailing at its own guard with no path back to an unlocked shell except reloading the page. This is the one bound on how long a single document's own busy report is trusted before the shell gives up waiting on it and hands control back to the reader.
const DOCUMENT_BUSY_TIMEOUT_MS = 30_000;

export type TabbedAppTemplateAction = {
  kind: PdfTemplateKind;
  label: string;
  renderIcon: (size: number) => ReactNode;
};

type TabbedAppMenuAction = {
  label: string;
  onSelect: () => Promise<void> | void;
  renderIcon: (size: number) => ReactNode;
};

const TEMPLATE_ACTIONS: TabbedAppTemplateAction[] = [
  {
    kind: "a4Blank",
    label: "New Blank A4",
    renderIcon: (size) => <File size={size} />,
  },
  {
    kind: "a4Lined",
    label: "New Lined A4",
    renderIcon: (size) => <FileText size={size} />,
  },
  {
    kind: "a4Cornell",
    label: "New A4 Cornell",
    renderIcon: (size) => <PanelsLeftBottom size={size} />,
  },
];

type TabbedAppOpenDocument = {
  fileKey?: string;
  hasUnsavedChanges: boolean;
  id: string;
  session: SensitiveTabbedAppDocumentSession | null;
  source: PdfDocumentEditorSource;
  title: string;
};

export type TabbedAppOpenDocumentSummary = {
  active: boolean;
  fileKey?: string;
  hasUnsavedChanges: boolean;
  id: string;
  title: string;
};

export type TabbedAppCloseDocumentsRequest = {
  canSaveChanges: boolean;
  dirtyCount: number;
  documents: TabbedAppOpenDocumentSummary[];
};

type CloseDocumentsDecision = "cancel" | "discard" | "save";

type SessionUpdate = {
  documentId: string;
  session: SensitiveTabbedAppDocumentSession;
};

type TabContextMenuState = {
  documentId: string;
  x: number;
  y: number;
};

type MenuPosition = {
  x: number;
  y: number;
};

type CloseConfirmationState = TabbedAppCloseDocumentsRequest & {
  requestId: number;
};

type SaveDestinationRequest = {
  documentIds: string[];
};

type RenameDialogState = {
  documentId: string;
  value: string;
};

export type TabbedAppDocumentOptions = PdfDocumentEditorHostCapabilities &
  Pick<
    TabbedAppDocumentProps,
    | "allowEditing"
    | "allowImageAnnotations"
    | "confirmDiscardChanges"
    | "onPrintHighlightUnderlinesChange"
  >;

export type TabbedAppOpenDocumentRequest =
  | { kind: "template"; template: PdfTemplateKind }
  | {
      kind: "source";
      options?: { fileKey?: string; title?: string };
      source: PdfDocumentEditorSourceInput;
    };

export type TabbedAppHomeRenderProps = {
  dragActive: boolean;
  openPdfDocuments: (request?: TabbedAppOpenDocumentRequest) => Promise<void>;
  templateActions: TabbedAppTemplateAction[];
};

type PanelSide = "left" | "right";

export type TabbedAppShellHandle = {
  closeAllDocuments: () => Promise<boolean>;
  saveAllDocuments: () => Promise<void>;
  confirmWindowClose: () => Promise<boolean>;
  focusHome: () => void;
  getDocuments: () => TabbedAppOpenDocumentSummary[];
  openDocument: (document: TabbedAppHostDocument) => void;
  openDocuments: (documents: TabbedAppHostDocument[]) => void;
  openSource: (
    source: PdfDocumentEditorSourceInput,
    options?: { fileKey?: string; title?: string },
  ) => void;
  showNotice: (message: string, options?: ShowNoticeOptions) => void;
};

export type TabbedAppShellProps = {
  className?: string;
  confirmCloseDocuments?: (
    request: TabbedAppCloseDocumentsRequest,
  ) => boolean | Promise<boolean>;
  fileAdapter: TabbedAppHostAdapter;
  initialDocuments?: TabbedAppHostDocument[];
  newTabMenuActions?: TabbedAppMenuAction[];
  onDocumentsChange?: (documents: TabbedAppOpenDocumentSummary[]) => void;
  renderHome?: (props: TabbedAppHomeRenderProps) => ReactNode;
  documentOptions?: TabbedAppDocumentOptions;
};

const DEFAULT_DOCUMENT_OPTIONS: TabbedAppDocumentOptions = {};

export const TabbedAppShell = forwardRef<
  TabbedAppShellHandle,
  TabbedAppShellProps
>(function TabbedAppShell(
  {
    className,
    confirmCloseDocuments,
    fileAdapter,
    initialDocuments = [],
    newTabMenuActions = [],
    onDocumentsChange,
    renderHome,
    documentOptions = DEFAULT_DOCUMENT_OPTIONS,
  }: TabbedAppShellProps,
  ref,
) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const tabsNavRef = useRef<HTMLElement>(null);
  const initialDocumentsOpenedRef = useRef(false);
  const nextDocumentIdRef = useRef(0);
  const documentRefs = useRef(new Map<string, TabbedAppDocumentHandle>());
  const [activeDocumentId, setActiveDocumentId] = useState<string | null>(null);
  const [documents, setDocuments] = useState<TabbedAppOpenDocument[]>([]);
  const [dragActive, setDragActive] = useState(false);
  // `activeDocumentId` is the left panel and the shell's one idea of "the document"; the right must always name one, or the split closes.
  const [splitView, setSplitView] = useState(false);
  const [secondaryDocumentId, setSecondaryDocumentId] = useState<string | null>(
    null,
  );
  const [activePanel, setActivePanel] = useState<PanelSide>("left");
  const [splitDirection, setSplitDirection] = useState<SplitAxis>("row");
  // The primary panel's share of the split; the secondary panel takes the rest, so one number describes both.
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [newTabMenuOpen, setNewTabMenuOpen] = useState(false);
  const [newPageSizeDialogOpen, setNewPageSizeDialogOpen] = useState(false);
  const [newTabMenuPosition, setNewTabMenuPosition] = useState<MenuPosition>({
    x: 0,
    y: 0,
  });
  const [tabListMenuOpen, setTabListMenuOpen] = useState(false);
  // On by default: a pale highlight is lost on the black-and-white printers most people print to, and on a colour one the underline is in the highlight's own colour. One choice for every tab, kept for this visit only, as the app stores nothing.
  const [printHighlightUnderlines, setPrintHighlightUnderlines] =
    useState(true);
  const [tabListMenuPosition, setTabListMenuPosition] = useState<MenuPosition>({
    x: 0,
    y: 0,
  });
  const [tabContextMenu, setTabContextMenu] =
    useState<TabContextMenuState | null>(null);
  const [closeConfirmation, setCloseConfirmation] =
    useState<CloseConfirmationState | null>(null);
  const [saveDestinationRequest, setSaveDestinationRequest] =
    useState<SaveDestinationRequest | null>(null);
  const [renameDialog, setRenameDialog] = useState<RenameDialogState | null>(
    null,
  );
  const [busyDocumentIds, setBusyDocumentIds] = useState<Set<string>>(
    () => new Set(),
  );
  // See handleDocumentBusyChange: one timeout per document currently marked busy, so a real onBusyChange(id, false) - or a fresh busy period - can cancel it before it ever fires.
  const busyTimeoutsRef = useRef<Map<string, number>>(new Map());
  const [shellCommandBusy, setShellCommandBusy] = useState(false);
  const {
    notices,
    showNotice,
    dismissNotice,
    pauseNoticeTimers,
    resumeNoticeTimers,
  } = useTabbedAppNotices();
  const renameDialogTitleId = useId();
  const renameDialogRef = useRef<HTMLFormElement | null>(null);
  // Where focus lands when a dialog's trigger closed along with its menu.
  const tabbarRef = useRef<HTMLElement | null>(null);
  const activeDocumentIdRef = useLatestRef(activeDocumentId);
  const secondaryDocumentIdRef = useLatestRef(secondaryDocumentId);
  const splitViewRef = useLatestRef(splitView);
  const activePanelRef = useLatestRef(activePanel);
  useFocusTrap(renameDialogRef, renameDialog !== null, tabbarRef);
  const openHostDocumentsEvent = useEventCallback(openHostDocuments);
  const notifyDocumentsChangeEvent = useEventCallback(() => {
    onDocumentsChange?.(documentSummaries());
  });
  const runDocumentCommandEvent = useEventCallback(runDocumentCommand);
  const saveDocumentsEvent = useEventCallback(() => void saveDocuments());
  const openPdfDocumentsEvent = useEventCallback(
    () => void handleOpenPdfRequest(),
  );
  const activeDocumentBusy = panelDocumentIds(
    activeDocumentId,
    splitView ? secondaryDocumentId : null,
  ).some((documentId) => busyDocumentIds.has(documentId));
  const shellLocked = shellCommandBusy || activeDocumentBusy;
  // Render-fresh: every command handler below bails when this reads true, and useLatestRef's usual one-commit-behind write would still read true - and silently drop the action - for one render after shellLocked genuinely cleared.
  const shellLockedRef = useRenderLatestRef(shellLocked);
  const splitResizer = useSplitResizer({
    axis: splitDirection,
    disabled: shellLocked,
    ratio: splitRatio,
    setRatio: setSplitRatio,
  });
  const closeConfirmationResolverRef = useRef<
    ((decision: CloseDocumentsDecision) => void) | null
  >(null);
  const documentsRef = useLatestRef(documents);
  // Parked sessions a tab's view has crashed past; see markDocumentViewCrashed.
  const crashedSessionsRef = useRef(
    new WeakSet<SensitiveTabbedAppDocumentSession>(),
  );
  const nextCloseConfirmationIdRef = useRef(0);
  const pendingHostDocumentsRef = useRef<TabbedAppHostDocument[]>([]);
  const {
    dropTab,
    finishTabDrag,
    handleTabbarDragOver,
    handleTabbarDrop,
    startTabDrag,
    tabDragState,
    updateTabDragTarget,
  } = useTabDragReorder({
    closeTabContextMenu,
    shellLockedRef,
    setDocuments,
    tabsNavRef,
  });

  // The tab strip grows to fill the bar so a tab can reach its own preferred width (see .tabbedapp-tabs), but "+" stays a fixed sibling outside it so an overflowing, scrolling strip never scrolls it out of reach. Left alone, that growth strands "+" wherever the strip's grown edge lands rather than right after the tabs, so this pins the strip back down to its own content width whenever that's narrower than what it grew to.
  useEffect(() => {
    const nav = tabsNavRef.current;
    if (!nav) {
      return;
    }

    let layoutFrame: number | null = null;
    let scrollFrame: number | null = null;

    // The strip's own edge fade (see .tabbedapp-tabs--overflowing and its --at-start/--at-end siblings) is the reader's only cue that it scrolls now that its scrollbar is hidden by design - only reachable with an extreme number of tabs, since the floor below lets a tab shrink well past where it used to force this.
    function updateScrollEdgeState() {
      if (!nav) {
        return;
      }
      const overflowing = nav.scrollWidth > nav.clientWidth + 1;
      const atStart = nav.scrollLeft <= 0;
      const atEnd = nav.scrollLeft >= nav.scrollWidth - nav.clientWidth - 1;
      nav.classList.toggle("tabbedapp-tabs--overflowing", overflowing);
      nav.classList.toggle("tabbedapp-tabs--at-start", atStart);
      nav.classList.toggle("tabbedapp-tabs--at-end", atEnd);
    }

    function syncTabStripWidth() {
      if (!nav) {
        return;
      }
      // scrollWidth only reports overflow, which there is none of while nav has grown wider than its content - measuring the last child's own edge is what actually says how much of that grown width is real.
      const lastChild = nav.lastElementChild;
      nav.style.flexBasis = "";
      nav.style.flexGrow = "";
      const needed = lastChild
        ? lastChild.getBoundingClientRect().right -
          nav.getBoundingClientRect().left
        : 0;
      const available = nav.clientWidth;
      // flex-basis alone is not a cap: flex-grow still claims leftover space from that starting point, so it has to be zeroed too, or this pins nothing.
      if (needed < available) {
        nav.style.flexBasis = `${needed}px`;
        nav.style.flexGrow = "0";
      }
      updateScrollEdgeState();
    }
    function scheduleLayoutSync() {
      if (layoutFrame !== null) {
        window.cancelAnimationFrame(layoutFrame);
      }
      layoutFrame = window.requestAnimationFrame(syncTabStripWidth);
    }
    function scheduleScrollSync() {
      if (scrollFrame !== null) {
        window.cancelAnimationFrame(scrollFrame);
      }
      scrollFrame = window.requestAnimationFrame(updateScrollEdgeState);
    }

    scheduleLayoutSync();
    const observer = new ResizeObserver(scheduleLayoutSync);
    if (nav.parentElement) {
      observer.observe(nav.parentElement);
    }
    nav.addEventListener("scroll", scheduleScrollSync, { passive: true });
    return () => {
      if (layoutFrame !== null) {
        window.cancelAnimationFrame(layoutFrame);
      }
      if (scrollFrame !== null) {
        window.cancelAnimationFrame(scrollFrame);
      }
      observer.disconnect();
      nav.removeEventListener("scroll", scheduleScrollSync);
    };
  }, [documents.length, splitView, splitDirection, splitRatio]);

  function visibleDocumentIds() {
    return panelDocumentIds(
      activeDocumentIdRef.current,
      splitViewRef.current ? secondaryDocumentIdRef.current : null,
    );
  }

  function documentSummaries(): TabbedAppOpenDocumentSummary[] {
    return documentSummariesFor(documentsRef.current);
  }

  function documentSummariesFor(
    sourceDocuments: TabbedAppOpenDocument[],
    dirtyDocumentIds?: Set<string>,
  ): TabbedAppOpenDocumentSummary[] {
    const activeId = activeDocumentIdRef.current;
    return sourceDocuments.map((document) => ({
      active: document.id === activeId,
      fileKey: document.fileKey,
      hasUnsavedChanges:
        dirtyDocumentIds?.has(document.id) ?? document.hasUnsavedChanges,
      id: document.id,
      title: document.title,
    }));
  }

  async function confirmDocumentClose(
    closingDocuments: TabbedAppOpenDocument[],
    dirtyCount: number,
    dirtyDocumentIds?: Set<string>,
    canSaveChanges = false,
  ) {
    if (dirtyCount === 0) {
      return "discard" as const;
    }

    const request = {
      canSaveChanges,
      dirtyCount,
      documents: documentSummariesFor(closingDocuments, dirtyDocumentIds),
    };

    if (confirmCloseDocuments) {
      try {
        return (await confirmCloseDocuments(request)) ? "discard" : "cancel";
      } catch {
        showNotice("Could not confirm. Nothing was closed.", {
          tone: "danger",
        });
        return "cancel" as const;
      }
    }

    return requestCloseConfirmation(request);
  }

  function requestCloseConfirmation(request: TabbedAppCloseDocumentsRequest) {
    closeConfirmationResolverRef.current?.("cancel");
    return new Promise<CloseDocumentsDecision>((resolve) => {
      closeConfirmationResolverRef.current = resolve;
      nextCloseConfirmationIdRef.current += 1;
      setCloseConfirmation({
        ...request,
        requestId: nextCloseConfirmationIdRef.current,
      });
    });
  }

  function resolveCloseConfirmation(decision: CloseDocumentsDecision) {
    closeConfirmationResolverRef.current?.(decision);
    closeConfirmationResolverRef.current = null;
    setCloseConfirmation(null);
  }

  function cancelCloseConfirmation() {
    if (!closeConfirmationResolverRef.current) {
      setCloseConfirmation(null);
      return;
    }

    resolveCloseConfirmation("cancel");
  }

  useImperativeHandle(ref, () => ({
    closeAllDocuments,
    saveAllDocuments: async () => {
      await saveDocuments();
    },
    confirmWindowClose,
    focusHome: selectHome,
    getDocuments: documentSummaries,
    openDocument: (document) => openImperativeDocuments([document]),
    openDocuments: openImperativeDocuments,
    openSource: openSourceDocument,
    showNotice,
  }));

  // See loadDocumentView: fetched while nothing else is happening, so a launch that arrives later finds it already loaded. Not while an app update waits: this window may be about to hand over to it (applyWaitingUpdate in src/browserapp/pwa.ts), and a fetch through the outgoing service worker at that moment can stall the handover.
  useEffect(() => {
    const warm = () =>
      void (async () => {
        const registration = await navigator.serviceWorker
          ?.getRegistration()
          .catch(() => undefined);
        if (registration?.waiting || registration?.installing) return;
        await loadDocumentView();
      })().catch(() => undefined);
    if (window.requestIdleCallback) {
      const handle = window.requestIdleCallback(warm, { timeout: 2_000 });
      return () => window.cancelIdleCallback(handle);
    }
    const timeout = window.setTimeout(warm, 1_000);
    return () => window.clearTimeout(timeout);
  }, []);

  useEffect(() => {
    if (shellLocked || pendingHostDocumentsRef.current.length === 0) {
      return;
    }

    const pendingDocuments = pendingHostDocumentsRef.current.splice(0);
    openHostDocumentsEvent(pendingDocuments);
  }, [openHostDocumentsEvent, shellLocked]);

  // Enforces the split invariant for every route out of a document at once.
  useEffect(() => {
    if (!splitView) {
      return;
    }

    if (activeDocumentId === null) {
      setSplitView(false);
      setSecondaryDocumentId(null);
      setActivePanel("left");
      return;
    }

    if (!documents.some((document) => document.id === secondaryDocumentId)) {
      setSecondaryDocumentId(activeDocumentId);
    }
  }, [activeDocumentId, documents, secondaryDocumentId, splitView]);

  useEffect(() => {
    if (initialDocumentsOpenedRef.current || initialDocuments.length === 0) {
      return;
    }

    initialDocumentsOpenedRef.current = true;
    openHostDocumentsEvent(initialDocuments);
  }, [initialDocuments, openHostDocumentsEvent]);

  useEffect(
    () => () => {
      closeConfirmationResolverRef.current?.("cancel");
      closeConfirmationResolverRef.current = null;
    },
    [],
  );

  useEffect(() => {
    notifyDocumentsChangeEvent();
  }, [activeDocumentId, documents, notifyDocumentsChangeEvent]);

  // Registered for the shell's lifetime, so it precedes a newly opened tab's own handler and stopImmediatePropagation stops that one running twice.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey)) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === "o") {
        event.preventDefault();
        event.stopImmediatePropagation();
        void openPdfDocumentsEvent();
        return;
      }

      const command =
        key === "p"
          ? "print"
          : key === "s"
            ? event.shiftKey
              ? "saveAll"
              : "save"
            : null;
      if (!command) {
        return;
      }

      // Before the no-document bail: printing the home tab can hang Chromium.
      event.preventDefault();
      event.stopImmediatePropagation();

      // Save All spans tabs, so it needs no active document.
      if (command === "saveAll") {
        void saveDocumentsEvent();
        return;
      }

      // In split view, Ctrl+S/Ctrl+P must act on whichever pane the reader is actually looking at, not always the left one - same left/right resolution showDocumentInPanel and selectDocument already use.
      const focusedDocumentId =
        splitViewRef.current && activePanelRef.current === "right"
          ? secondaryDocumentIdRef.current
          : activeDocumentIdRef.current;
      if (!focusedDocumentId) {
        return;
      }

      void runDocumentCommandEvent(focusedDocumentId, command);
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeDocumentIdRef,
    activePanelRef,
    openPdfDocumentsEvent,
    runDocumentCommandEvent,
    saveDocumentsEvent,
    secondaryDocumentIdRef,
    splitViewRef,
  ]);

  // The active file's name, not the product's: the installed app's title bar already shows the app's name beside the page title, so a title that was the app's name too read twice.
  const activeDocumentTitle = documents.find(
    (document) => document.id === activeDocumentId,
  )?.title;
  useEffect(() => {
    const unsaved = documents.some((document) => document.hasUnsavedChanges);
    document.title = `${unsaved ? "*" : ""}${activeDocumentTitle || PRODUCT_NAME}`;
  }, [activeDocumentTitle, documents]);

  useEffect(() => {
    if (
      tabContextMenu &&
      !documents.some((document) => document.id === tabContextMenu.documentId)
    ) {
      setTabContextMenu(null);
    }
  }, [documents, tabContextMenu]);

  // A close from inside the list stays open for closing several in a row (see closeDocument's own callers below) - but with nothing left to list, it has to go too.
  useEffect(() => {
    if (tabListMenuOpen && documents.length === 0) {
      setTabListMenuOpen(false);
    }
  }, [documents.length, tabListMenuOpen]);

  useEffect(() => {
    if (
      renameDialog &&
      !documents.some((document) => document.id === renameDialog.documentId)
    ) {
      setRenameDialog(null);
    }
  }, [documents, renameDialog]);

  useEffect(() => {
    if (!renameDialog) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setRenameDialog(null);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [renameDialog]);

  useDismissOnOutsidePress(
    Boolean(tabContextMenu),
    ".tabbedapp-tab-context-menu",
    closeTabContextMenu,
  );
  useDismissOnOutsidePress(
    newTabMenuOpen,
    ".tabbedapp-tabbar-actions",
    closeNewTabMenu,
  );
  useDismissOnOutsidePress(
    tabListMenuOpen,
    ".tabbedapp-tab-list-toggle-group",
    closeTabListMenu,
  );

  const updateDocumentDirtyState = useCallback(
    (documentId: string, hasUnsavedChanges: boolean) => {
      setDocuments((current) =>
        current.map((document) =>
          document.id === documentId
            ? { ...document, hasUnsavedChanges }
            : document,
        ),
      );
    },
    [],
  );

  // Mirrors a mounted document's own fileKey/saveTarget onto its record, so neither lags behind what the core is actually using: the record is what a parked save and the already-open-tab dedup both read.
  const updateDocumentSaveTarget = useCallback(
    (documentId: string, change: PdfSaveTargetChange) => {
      setDocuments((current) => {
        const next = current.map((document) =>
          document.id === documentId
            ? {
                ...document,
                fileKey: change.fileKey ?? undefined,
                source: {
                  ...document.source,
                  fileKey: change.fileKey ?? undefined,
                  saveTarget: change.saveTarget,
                },
              }
            : document,
        );
        documentsRef.current = next;
        return next;
      });
    },
    [documentsRef],
  );

  const updateDocumentTitle = useCallback(
    (documentId: string, title: string) => {
      const cleanedTitle = cleanDocumentTitle(title);
      if (!cleanedTitle || cleanedTitle === PRODUCT_NAME) {
        return;
      }

      setDocuments((current) =>
        current.map((document) =>
          document.id === documentId
            ? { ...document, title: cleanedTitle }
            : document,
        ),
      );
    },
    [],
  );

  // A crashed view never hands its session back, so its tab's parked one is older than what the reader last saw - and than the file itself, if they saved since. The session object is marked rather than the tab, so the next capture, once that tab mounts again, clears it.
  const registerDocumentRef = useCallback(
    (documentId: string): RefCallback<TabbedAppDocumentHandle> =>
      (handle) => {
        if (handle) {
          documentRefs.current.set(documentId, handle);
        } else {
          documentRefs.current.delete(documentId);
        }
      },
    [],
  );

  const forceClearBusyDocument = useCallback(
    (documentId: string) => {
      busyTimeoutsRef.current.delete(documentId);
      // handleDocumentBusyChange cancels this timeout the moment the document reports itself clear, so by the time it actually fires the document is still on record as busy - but reading that off a captured busyDocumentIds would risk a stale close over the state setter's own always-current value, so the check happens inside it.
      let wasBusy = false;
      setBusyDocumentIds((current) => {
        if (!current.has(documentId)) {
          return current;
        }
        wasBusy = true;
        const next = new Set(current);
        next.delete(documentId);
        return next;
      });
      if (wasBusy) {
        showNotice(
          "A document is taking longer than expected, so its controls have been unlocked. It may still be mid-operation.",
          { tone: "warning" },
        );
      }
    },
    [showNotice],
  );

  const handleDocumentBusyChange = useCallback(
    (documentId: string, busy: boolean, operation?: DocumentBusyOperation) => {
      const pendingTimeout = busyTimeoutsRef.current.get(documentId);
      if (pendingTimeout !== undefined) {
        window.clearTimeout(pendingTimeout);
        busyTimeoutsRef.current.delete(documentId);
      }

      // Not for a save: it always settles (see DocumentBusyOperation), and unlocking mid-write is exactly what must not happen.
      if (busy && operation !== "save") {
        busyTimeoutsRef.current.set(
          documentId,
          window.setTimeout(
            () => forceClearBusyDocument(documentId),
            DOCUMENT_BUSY_TIMEOUT_MS,
          ),
        );
      }

      setBusyDocumentIds((current) => {
        const isCurrentlyBusy = current.has(documentId);
        if (isCurrentlyBusy === busy) {
          return current;
        }

        const next = new Set(current);
        if (busy) {
          next.add(documentId);
        } else {
          next.delete(documentId);
        }
        return next;
      });
    },
    [forceClearBusyDocument],
  );

  const markDocumentViewCrashed = useCallback(
    (documentId: string) => {
      const session = documentsRef.current.find(
        (document) => document.id === documentId,
      )?.session;
      if (session) {
        crashedSessionsRef.current.add(session);
      }
      // A view that went down never reports its load finished, and the shell, waiting on it, held every file opened after it in its queue until the busy watchdog gave up 30 seconds later: opening several files at once showed one broken tab and nothing else.
      handleDocumentBusyChange(documentId, false);
    },
    [documentsRef, handleDocumentBusyChange],
  );

  // Unmounting the whole shell (a host tearing it down) leaves nothing for a pending timeout to unlock; only cancelling it avoids a setState on a component that no longer exists.
  useEffect(
    () => () => {
      for (const timeout of busyTimeoutsRef.current.values()) {
        window.clearTimeout(timeout);
      }
      busyTimeoutsRef.current.clear();
    },
    [],
  );

  async function runShellLockedTask<T>(task: () => Promise<T>) {
    if (shellLockedRef.current) {
      return null;
    }

    setShellCommandBusy(true);
    try {
      return await task();
    } finally {
      setShellCommandBusy(false);
    }
  }

  function captureMountedSessions(documentIds = visibleDocumentIds()) {
    const updates: SessionUpdate[] = [];
    for (const documentId of new Set(documentIds)) {
      const session = documentRefs.current
        .get(documentId)
        ?.captureSessionForTabCache();
      if (session) {
        updates.push({ documentId, session });
      }
    }

    if (updates.length > 0) {
      const updatesByDocumentId = new Map(
        updates.map((update) => [update.documentId, update.session]),
      );
      setDocuments((current) =>
        current.map((document) => {
          const session = updatesByDocumentId.get(document.id);
          return session && session.sourceId === document.source.sourceId
            ? applySessionToDocument(document, session)
            : document;
        }),
      );
    }

    return updates;
  }

  function releaseDocumentsLeavingView(nextVisibleIds: string[]) {
    const nextVisibleIdSet = new Set(nextVisibleIds);
    for (const currentVisibleId of visibleDocumentIds()) {
      if (!nextVisibleIdSet.has(currentVisibleId)) {
        releaseDocumentResources(currentVisibleId);
      }
    }
  }

  // Mirror of releaseDocumentsLeavingView: an entering document always mounts a fresh view and starts a real load, but busyDocumentIds only reflects that once the view mounts and reports it - a gap a fast follow-up action can land in first and be silently dropped. onBusyChange still owns clearing it once that real load finishes.
  function markDocumentsEnteringViewBusy(nextVisibleIds: string[]) {
    const currentVisibleIdSet = new Set(visibleDocumentIds());
    for (const nextVisibleId of nextVisibleIds) {
      if (!currentVisibleIdSet.has(nextVisibleId)) {
        handleDocumentBusyChange(nextVisibleId, true);
      }
    }
  }

  function releaseDocumentResources(documentId: string) {
    const handle = documentRefs.current.get(documentId);
    if (!handle) {
      return;
    }

    documentRefs.current.delete(documentId);
    handleDocumentBusyChange(documentId, false);
    window.setTimeout(() => {
      void handle.releaseRenderResources().catch(() => undefined);
    }, 0);
  }

  function handleFileInputChange(event: ReactChangeEvent<HTMLInputElement>) {
    if (shellLockedRef.current) {
      event.target.value = "";
      return;
    }

    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    openHostDocuments(fileAdapter.pdfDocumentsFromFileInput?.(files) ?? []);
  }

  function openTabbedDocuments(openedDocuments: TabbedAppOpenDocument[]) {
    if (shellLockedRef.current) {
      return;
    }

    const firstOpenedId = openedDocuments[0]?.id ?? null;
    if (!firstOpenedId) {
      return;
    }

    captureMountedSessions();
    // The opened document takes the left panel only: a two-document split keeps its second panel's document on screen.
    releaseDocumentsLeavingView(
      panelDocumentIds(
        firstOpenedId,
        splitViewRef.current ? secondaryDocumentIdRef.current : null,
      ),
    );
    setDocuments((current) => {
      const next = [...current, ...openedDocuments];
      // useLatestRef's effect is too late if this is called again first.
      documentsRef.current = next;
      return next;
    });
    setActiveDocumentId(firstOpenedId);
  }

  /* A source's own targets win, so a file opened in place writes to itself. */
  function withHostWriteTargets(
    source: PdfDocumentEditorSourceInput,
    fileKey?: string,
  ) {
    return {
      ...source,
      downloadTarget:
        source.downloadTarget ?? fileAdapter.downloadTarget ?? null,
      fileKey: source.fileKey ?? fileKey,
      saveAsTarget: source.saveAsTarget ?? fileAdapter.saveAsTarget ?? null,
    };
  }

  function openGeneratedDocument(sourceInput: PdfDocumentEditorSourceInput) {
    const id = nextDocumentId(sourceInput.name, nextDocumentIdRef);
    const sourceWithHostTargets = withHostWriteTargets(sourceInput);
    openTabbedDocuments([
      {
        hasUnsavedChanges: Boolean(
          sourceWithHostTargets.markDirty ||
          sourceWithHostTargets.initialAnnotations?.length,
        ),
        id,
        session: null,
        source: attachPdfSourceId(sourceWithHostTargets, id),
        title: cleanDocumentTitle(sourceWithHostTargets.name),
      },
    ]);
  }

  function openImperativeDocuments(hostDocuments: TabbedAppHostDocument[]) {
    if (shellLockedRef.current) {
      pendingHostDocumentsRef.current.push(...hostDocuments);
      return;
    }

    openHostDocuments(hostDocuments);
  }

  /* Shared by the imperative openSource handle and the home screen's own source-opening request, so a resolved file opens the same way regardless of which one handed it in. */
  function openSourceDocument(
    source: PdfDocumentEditorSourceInput,
    options: { fileKey?: string; title?: string } = {},
  ) {
    openImperativeDocuments([
      { fileKey: options.fileKey, source, title: options.title },
    ]);
  }

  function openHostDocuments(hostDocuments: TabbedAppHostDocument[]) {
    if (shellLockedRef.current) {
      return;
    }

    warmPdfRuntimeCaches();

    if (hostDocuments.length === 0) {
      return;
    }

    const existingDocumentsByFileKey = new Map(
      documentsRef.current
        .filter((document) => document.fileKey)
        .map((document) => [document.fileKey, document]),
    );
    const newDocuments: TabbedAppHostDocument[] = [];
    const seenNewFileKeys = new Set<string>();
    let firstDuplicateDocumentId: string | null = null;
    for (const document of hostDocuments) {
      const fileKey = document.fileKey;
      if (!fileKey) {
        newDocuments.push(document);
        continue;
      }

      const duplicateDocument = existingDocumentsByFileKey.get(fileKey);
      if (duplicateDocument) {
        firstDuplicateDocumentId ??= duplicateDocument.id;
        continue;
      }

      if (!seenNewFileKeys.has(fileKey)) {
        seenNewFileKeys.add(fileKey);
        newDocuments.push(document);
      }
    }

    if (newDocuments.length === 0) {
      if (firstDuplicateDocumentId) {
        selectDocument(firstDuplicateDocumentId);
      }
      return;
    }

    const openedDocuments = newDocuments.map(({ fileKey, source, title }) => {
      const id = nextDocumentId(source.name, nextDocumentIdRef);
      const sourceWithHostTargets = withHostWriteTargets(source, fileKey);
      return {
        fileKey,
        hasUnsavedChanges: Boolean(
          sourceWithHostTargets.markDirty ||
          sourceWithHostTargets.initialAnnotations?.length,
        ),
        id,
        session: null,
        source: attachPdfSourceId(sourceWithHostTargets, id),
        title: cleanDocumentTitle(title ?? sourceWithHostTargets.name),
      };
    });

    openTabbedDocuments(openedDocuments);
  }

  function selectHome() {
    if (shellLockedRef.current || activeDocumentIdRef.current === null) {
      return;
    }

    captureMountedSessions();
    releaseDocumentsLeavingView([]);
    setActiveDocumentId(null);
  }

  function selectDocument(documentId: string) {
    showDocumentInPanel(
      documentId,
      splitViewRef.current ? activePanelRef.current : "left",
    );
  }

  /** Every route that changes what is on screen goes through here, because a document leaving view must be captured before it unmounts - its annotations and unsaved bytes are in that session alone. */
  function showDocumentInPanel(documentId: string, panel: PanelSide) {
    if (shellLockedRef.current) {
      return;
    }

    const split = splitViewRef.current;
    const nextActiveId =
      panel === "left" ? documentId : activeDocumentIdRef.current;
    const nextSecondaryId = !split
      ? null
      : panel === "right"
        ? documentId
        : secondaryDocumentIdRef.current;
    if (
      nextActiveId === activeDocumentIdRef.current &&
      nextSecondaryId === secondaryDocumentIdRef.current
    ) {
      return;
    }

    const nextVisibleIds = panelDocumentIds(nextActiveId, nextSecondaryId);
    captureMountedSessions();
    releaseDocumentsLeavingView(nextVisibleIds);
    markDocumentsEnteringViewBusy(nextVisibleIds);
    setActiveDocumentId(nextActiveId);
    if (split) {
      setSecondaryDocumentId(nextSecondaryId);
    }
  }

  function closeSplitView() {
    if (shellLockedRef.current) {
      return;
    }

    captureMountedSessions();
    releaseDocumentsLeavingView(panelDocumentIds(activeDocumentId, null));
    setSplitView(false);
    setSecondaryDocumentId(null);
    setActivePanel("left");
  }

  function openSplit(direction: SplitAxis, targetDocumentId: string) {
    if (shellLockedRef.current || activeDocumentId === null) {
      return;
    }

    // A fresh split always starts even; re-picking one that's already open is a swap, and keeps whatever ratio the reader dragged it to.
    const isFirstSplit = !splitView;
    if (isFirstSplit) {
      setSplitRatio(0.5);
    }

    // Re-picking Split Right/Down while already split swaps the secondary document instead of being blocked, so whatever it displaces needs the same capture-then-release a close gives it - otherwise its live scroll and undo state would be silently dropped, not just hidden.
    const nextVisibleIds = panelDocumentIds(activeDocumentId, targetDocumentId);
    captureMountedSessions();
    releaseDocumentsLeavingView(nextVisibleIds);
    markDocumentsEnteringViewBusy(nextVisibleIds);
    // The first split onto a second document also moves the active document's own view from tabbedapp-content's direct child into the panel wrapper markup below - a different position React remounts rather than updates, so it is about to run a real load too, same as the incoming secondary. A re-pick or a secondary swap keeps that wrapper in place, so only the entrant above needs this.
    if (isFirstSplit && targetDocumentId !== activeDocumentId) {
      handleDocumentBusyChange(activeDocumentId, true);
    }
    setSplitDirection(direction);
    setSplitView(true);
    setSecondaryDocumentId(targetDocumentId);
    setActivePanel("right");
    closeTabContextMenu();
  }

  async function closeDocument(
    documentId: string,
    { skipConfirm = false }: { skipConfirm?: boolean } = {},
  ) {
    if (shellLockedRef.current) {
      return false;
    }

    const session = documentRefs.current
      .get(documentId)
      ?.captureSessionForTabCache();
    const currentDocuments = documentsRef.current;
    const documentIndex = currentDocuments.findIndex(
      (item) => item.id === documentId,
    );
    const document = currentDocuments[documentIndex];
    if (!document) {
      return true;
    }
    const hasUnsavedChanges =
      session?.hasUnsavedChanges ?? document.hasUnsavedChanges;

    if (hasUnsavedChanges && !skipConfirm) {
      const decision = await confirmDocumentClose(
        [document],
        1,
        new Set([document.id]),
        canSaveClosingDocuments([document], new Set([document.id])),
      );
      if (decision === "cancel") {
        return false;
      }
      if (
        decision === "save" &&
        !(await saveDocumentBeforeClose([document.id]))
      ) {
        return false;
      }
    }

    const latestDocuments = documentsRef.current;
    const latestDocumentIndex = latestDocuments.findIndex(
      (item) => item.id === documentId,
    );
    if (latestDocumentIndex < 0) {
      return true;
    }

    // Closing one side of a split remounts the document that stays, from its record - re-captured now, as closeDocumentGroup does, or it comes back without every edit since it was last parked.
    const freshSessionsByDocumentId = new Map(
      captureMountedSessions().map((update) => [
        update.documentId,
        update.session,
      ]),
    );
    const remainingDocuments = latestDocuments
      .filter((item) => item.id !== documentId)
      .map((item) => {
        const session = freshSessionsByDocumentId.get(item.id);
        return session && session.sourceId === item.source.sourceId
          ? applySessionToDocument(item, session)
          : item;
      });
    const activeId = activeDocumentIdRef.current;
    const nextActiveId =
      activeId === documentId
        ? (remainingDocuments[
            Math.min(
              Math.max(latestDocumentIndex, 0),
              remainingDocuments.length - 1,
            )
          ]?.id ?? null)
        : activeId;

    documentsRef.current = remainingDocuments;
    setDocuments(remainingDocuments);
    setActiveDocumentId(nextActiveId);
    closeSplitViewIfSecondaryIsClosing(new Set([documentId]));
    releaseDocumentResources(documentId);
    return true;
  }

  // A closing tab may be the split view's own secondary pane, which (unlike the primary above) has no other tab to fall back to - closed the same way the dedicated Close Split button does, rather than leaving splitView on with a secondaryDocumentId that names a tab that no longer exists (rendering already falls back to a single pane when that happens, but the stale split state then confuses the next split/close).
  function closeSplitViewIfSecondaryIsClosing(closingIds: ReadonlySet<string>) {
    if (
      !splitViewRef.current ||
      secondaryDocumentIdRef.current === null ||
      !closingIds.has(secondaryDocumentIdRef.current)
    ) {
      return;
    }
    setSplitView(false);
    setSecondaryDocumentId(null);
    setActivePanel("left");
  }

  async function closeDocumentGroup(
    documentIds: string[],
    focusFallbackId: string,
  ) {
    if (shellLockedRef.current) {
      return false;
    }

    const uniqueDocumentIds = new Set(documentIds);
    if (uniqueDocumentIds.size === 0) {
      return true;
    }

    const mountedSessionUpdates = captureMountedSessions();
    const sessionsByDocumentId = new Map(
      mountedSessionUpdates.map((update) => [
        update.documentId,
        update.session,
      ]),
    );
    const currentDocuments = documentsRef.current;
    const closingDocuments = currentDocuments.filter((document) =>
      uniqueDocumentIds.has(document.id),
    );

    if (closingDocuments.length === 0) {
      return true;
    }

    const dirtyClosingDocumentIds = new Set<string>();
    const dirtyClosingCount = closingDocuments.filter((document) => {
      const session = sessionsByDocumentId.get(document.id);
      const hasUnsavedChanges =
        session?.hasUnsavedChanges ?? document.hasUnsavedChanges;
      if (hasUnsavedChanges) {
        dirtyClosingDocumentIds.add(document.id);
      }
      return hasUnsavedChanges;
    }).length;

    if (dirtyClosingCount > 0) {
      const decision = await confirmDocumentClose(
        closingDocuments,
        dirtyClosingCount,
        dirtyClosingDocumentIds,
        canSaveClosingDocuments(closingDocuments, dirtyClosingDocumentIds),
      );
      if (decision === "cancel") {
        return false;
      }
      if (
        decision === "save" &&
        !(await saveDocumentBeforeClose([...dirtyClosingDocumentIds]))
      ) {
        return false;
      }
    }

    // The confirm dialog and the save above both await on the reader, who is free to switch to a document that is not even closing and keep editing it while they wait - re-captured now, or a remaining document's record would be overwritten with a session from before that edit and lose track that it needs saving.
    const freshSessionsByDocumentId = new Map(
      captureMountedSessions().map((update) => [
        update.documentId,
        update.session,
      ]),
    );
    const latestDocuments = documentsRef.current;
    const remainingDocuments = latestDocuments
      .filter((document) => !uniqueDocumentIds.has(document.id))
      .map((document) => {
        const session = freshSessionsByDocumentId.get(document.id);
        return session && session.sourceId === document.source.sourceId
          ? applySessionToDocument(document, session)
          : document;
      });
    const activeId = activeDocumentIdRef.current;
    const nextActiveId =
      activeId && !uniqueDocumentIds.has(activeId)
        ? activeId
        : remainingDocuments.some((document) => document.id === focusFallbackId)
          ? focusFallbackId
          : (remainingDocuments[0]?.id ?? null);

    documentsRef.current = remainingDocuments;
    setDocuments(remainingDocuments);
    setActiveDocumentId(nextActiveId);
    closeSplitViewIfSecondaryIsClosing(uniqueDocumentIds);

    for (const documentId of uniqueDocumentIds) {
      releaseDocumentResources(documentId);
    }

    return true;
  }

  /** Whether "Save changes" may be offered: only when Save All can reach every dirty document being closed. */
  function canSaveClosingDocuments(
    closingDocuments: TabbedAppOpenDocument[],
    dirtyDocumentIds: Set<string>,
  ) {
    const closingDirty = closingDocuments.filter((document) =>
      dirtyDocumentIds.has(document.id),
    );
    return (
      closingDirty.length > 0 &&
      closingDirty.every(
        (document) =>
          // Firefox and Safari have no save target or Save As at all, so offering "Save changes" there led only to a dialog whose one action was disabled.
          documentCanSave(document) &&
          (Boolean(documentRefs.current.get(document.id)) ||
            Boolean(document.session)),
      )
    );
  }

  /** Saves an unmounted tab from its parked session rather than by mounting it. Anything without its own destination is left for the reader to resolve one file at a time, rather than guessed at with one upfront folder pick. */
  async function saveDocuments(documentIds?: string[]) {
    if (shellLockedRef.current) {
      return new Set(documentIds ?? []);
    }

    // Park first, or the batch saves the last tab switch's session.
    captureMountedSessions();
    const wanted = documentIds ? new Set(documentIds) : null;
    const dirty = documentsRef.current.filter(
      (document) =>
        document.hasUnsavedChanges && (!wanted || wanted.has(document.id)),
    );
    if (dirty.length === 0) {
      showNotice("No unsaved changes.");
      return new Set<string>();
    }

    const failedIds =
      (await runShellLockedTask(() => saveDocumentBatch(dirty))) ??
      new Set(dirty.map((document) => document.id));

    const unresolved = dirty.filter((document) => failedIds.has(document.id));
    // With no Save As for any of them, the dialog would offer only disabled buttons; the failure notice says what to do instead.
    if (unresolved.some(documentCanSaveAs)) {
      setSaveDestinationRequest({
        documentIds: unresolved.map((document) => document.id),
      });
    }

    return failedIds;
  }

  async function resolveSaveDestinationForDocument(documentId: string) {
    if (shellLockedRef.current) {
      return;
    }

    const document = documentsRef.current.find(
      (item) => item.id === documentId,
    );
    if (!document) {
      return;
    }

    const documentHandle = documentRefs.current.get(documentId);
    const saved = await runShellLockedTask(() =>
      documentHandle ? documentHandle.saveAs() : saveParkedDocumentAs(document),
    );
    if (!saved) {
      return;
    }

    setSaveDestinationRequest((current) => {
      if (!current) {
        return current;
      }
      const remaining = current.documentIds.filter((id) => id !== documentId);
      return remaining.length > 0 ? { documentIds: remaining } : null;
    });
  }

  async function saveParkedDocumentAs(document: TabbedAppOpenDocument) {
    const saveAsTarget = documentSaveAsTarget(document);
    const session = document.session;
    if (!saveAsTarget || !session) {
      return false;
    }

    try {
      const { documentEditorSessionAfterSave, documentEditorSessionOutput } =
        await import("./saveAllRuntime");
      const output = await documentEditorSessionOutput(session);
      const result = await saveAsTarget(
        async () => output.bytes,
        document.title,
      );
      if (!result) {
        return false;
      }

      const savedSession = documentEditorSessionAfterSave(session, output);
      const nextSession = composeTabbedAppSession(
        {
          ...savedSession,
          fileKey: result.fileKey ?? savedSession.fileKey,
          fileName: result.fileName ?? savedSession.fileName,
          saveTarget: result.saveTarget ?? savedSession.saveTarget,
        },
        session.chrome,
      );

      setDocuments((current) => {
        const next = current.map((item) =>
          item.id === document.id
            ? applySessionToDocument(item, nextSession)
            : item,
        );
        documentsRef.current = next;
        return next;
      });
      return true;
    } catch {
      return false;
    }
  }

  async function saveDocumentBatch(dirty: TabbedAppOpenDocument[]) {
    const { documentEditorSessionAfterSave, documentEditorSessionOutput } =
      await import("./saveAllRuntime");
    const failures: TabbedAppOpenDocument[] = [];
    const savedSessions = new Map<string, SensitiveTabbedAppDocumentSession>();
    let savedCount = 0;

    for (const document of dirty) {
      // The record only gates eligibility here (kept fresh by onSaveTargetChange); a mounted document is never written through a writer built from it, since the core's own target can have moved on since this record was last touched.
      const saveTarget = documentSaveTarget(document);
      if (!saveTarget) {
        failures.push(document);
        continue;
      }

      const documentHandle = documentRefs.current.get(document.id);
      if (documentHandle) {
        try {
          if (await documentHandle.save()) {
            savedCount += 1;
          } else {
            failures.push(document);
          }
        } catch {
          failures.push(document);
        }
        continue;
      }

      const write = async (
        bytes: Uint8Array,
      ): Promise<PdfSaveWithResult | undefined> =>
        (await saveTarget(bytes)) ?? undefined;

      try {
        const session = document.session;
        if (!session) {
          // Never mounted, so its bytes cannot be produced without rendering.
          failures.push(document);
          continue;
        }

        // Writing a copy its view crashed past could put older work over newer; left for the reader to Save As instead.
        if (crashedSessionsRef.current.has(session)) {
          failures.push(document);
          continue;
        }

        // A parked tab comes back with identities for the file just written.
        const output = await documentEditorSessionOutput(session);
        const result = await write(output.bytes);
        const savedSession = documentEditorSessionAfterSave(session, output);
        savedSessions.set(
          document.id,
          composeTabbedAppSession(
            {
              ...savedSession,
              fileKey: result?.fileKey ?? savedSession.fileKey,
              saveTarget: result?.saveTarget ?? savedSession.saveTarget,
            },
            session.chrome,
          ),
        );
        savedCount += 1;
      } catch {
        failures.push(document);
      }
    }

    if (savedSessions.size > 0) {
      setDocuments((current) => {
        const next = current.map((document) => {
          const session = savedSessions.get(document.id);
          return session ? applySessionToDocument(document, session) : document;
        });
        documentsRef.current = next;
        return next;
      });
    }

    reportSaveAllOutcome(savedCount, failures);
    return new Set(failures.map((document) => document.id));
  }

  function reportSaveAllOutcome(
    savedCount: number,
    failures: TabbedAppOpenDocument[],
  ) {
    const saved = `Saved ${savedCount} file${savedCount === 1 ? "" : "s"}.`;
    if (failures.length === 0) {
      showNotice(saved, { tone: "success" });
      return;
    }

    const named = failures
      .slice(0, 4)
      .map((document) => document.title)
      .join(", ");
    const rest = failures.length > 4 ? ` and ${failures.length - 4} more` : "";
    const downloadHint = failures.some(documentCanSaveAs)
      ? ""
      : " None of them can be saved from here, so use Download a copy to keep the changes.";
    showNotice(
      `${savedCount > 0 ? `${saved} ` : ""}Could not save ${named}${rest}. Those files still have unsaved changes.${downloadHint}`,
      { tone: "danger" },
    );
  }

  /** Read from the batch's own result, never documentsRef: onDirtyChange is a state update that has not committed by the time this returns. */
  async function saveDocumentBeforeClose(documentIds: string[]) {
    return (await saveDocuments(documentIds)).size === 0;
  }

  async function closeAllDocuments() {
    const documentIds = documentsRef.current.map((document) => document.id);
    if (documentIds.length === 0) {
      return true;
    }

    return closeDocumentGroup(
      documentIds,
      activeDocumentIdRef.current ?? documentIds[0],
    );
  }

  async function confirmWindowClose() {
    if (shellLockedRef.current) {
      return false;
    }

    const currentDocuments = documentsRef.current;
    const dirtyDocuments = currentDocuments.filter(
      (document) => document.hasUnsavedChanges,
    );
    if (dirtyDocuments.length === 0) {
      return true;
    }

    const dirtyDocumentIds = new Set(
      dirtyDocuments.map((document) => document.id),
    );
    const decision = await confirmDocumentClose(
      dirtyDocuments,
      dirtyDocuments.length,
      dirtyDocumentIds,
      canSaveClosingDocuments(dirtyDocuments, dirtyDocumentIds),
    );

    if (decision === "cancel") {
      return false;
    }
    if (decision === "save") {
      return saveDocumentBeforeClose([...dirtyDocumentIds]);
    }

    return true;
  }

  function openTabContextMenu(
    event: ReactMouseEvent<HTMLElement>,
    documentId: string,
  ) {
    event.preventDefault();
    event.stopPropagation();
    if (shellLockedRef.current) {
      return;
    }

    closeNewTabMenu();
    closeTabListMenu();
    const position = clampContextMenuPosition(event.clientX, event.clientY);
    setTabContextMenu({
      documentId,
      x: position.x,
      y: position.y,
    });
  }

  function closeTabContextMenu() {
    setTabContextMenu(null);
  }

  function closeNewTabMenu() {
    setNewTabMenuOpen(false);
  }

  function toggleNewTabMenu(event: ReactMouseEvent<HTMLButtonElement>) {
    if (shellLockedRef.current) {
      return;
    }

    closeTabContextMenu();
    closeTabListMenu();
    if (newTabMenuOpen) {
      setNewTabMenuOpen(false);
      return;
    }

    const bounds = event.currentTarget.getBoundingClientRect();
    setNewTabMenuPosition(
      clampMenuPosition(bounds.left, bounds.bottom + 4, 220, 150),
    );
    setNewTabMenuOpen(true);
  }

  function closeTabListMenu() {
    setTabListMenuOpen(false);
  }

  function toggleTabListMenu(event: ReactMouseEvent<HTMLButtonElement>) {
    if (shellLockedRef.current) {
      return;
    }

    closeTabContextMenu();
    closeNewTabMenu();
    if (tabListMenuOpen) {
      setTabListMenuOpen(false);
      return;
    }

    const bounds = event.currentTarget.getBoundingClientRect();
    setTabListMenuPosition(
      clampTabListMenuPosition(bounds.right, bounds.bottom + 4),
    );
    setTabListMenuOpen(true);
  }

  function selectDocumentFromTabList(documentId: string) {
    selectDocument(documentId);
    closeTabListMenu();
  }

  async function copyTabFilename(documentId: string) {
    const document = documentsRef.current.find(
      (item) => item.id === documentId,
    );
    if (!document) {
      return;
    }

    const stem = filenameStem(document.title);
    try {
      await navigator.clipboard.writeText(stem);
    } catch {
      showNotice("Could not copy filename.", { tone: "danger" });
    } finally {
      closeTabContextMenu();
    }
  }

  function openRenameDialog(documentId: string) {
    if (shellLockedRef.current) {
      return;
    }

    const document = documentsRef.current.find(
      (item) => item.id === documentId,
    );
    if (!document) {
      return;
    }

    closeTabContextMenu();
    setRenameDialog({
      documentId,
      value: filenameStem(document.title),
    });
  }

  async function submitRenameDialog() {
    if (!renameDialog || shellLockedRef.current) {
      return;
    }

    const documentHandle = documentRefs.current.get(renameDialog.documentId);
    if (!documentHandle) {
      setRenameDialog(null);
      return;
    }

    const nextName = pdfFileNameFromStem(renameDialog.value);
    if (!nextName) {
      return;
    }

    const saved = await runShellLockedTask(() =>
      documentHandle.saveAs(nextName),
    );
    if (saved) {
      setRenameDialog(null);
    }
  }

  async function runDocumentCommand(
    documentId: string,
    command: "downloadCopy" | "print" | "save" | "saveAs",
  ) {
    const documentHandle = documentRefs.current.get(documentId);
    closeTabContextMenu();
    if (!documentHandle || shellLockedRef.current) {
      return;
    }

    await runShellLockedTask(async () => {
      await documentHandle[command]();
    });
  }

  async function createTemplateDocument(kind: PdfTemplateKind) {
    if (shellLockedRef.current) {
      return;
    }

    closeNewTabMenu();
    try {
      const { createPdfTemplate } = await import("../pdfTemplates");
      const { bytes } = await createPdfTemplate(kind);
      openGeneratedDocument({
        bytes,
        markDirty: true,
        name: "Untitled.pdf",
      });
    } catch {
      showNotice("Could not create a new document.", { tone: "danger" });
    }
  }

  function openNewPageSizeDialog() {
    if (shellLockedRef.current) {
      return;
    }

    closeNewTabMenu();
    setNewPageSizeDialogOpen(true);
  }

  async function createBlankDocumentOfSize(size: PageSizeMm) {
    setNewPageSizeDialogOpen(false);
    if (shellLockedRef.current) {
      return;
    }

    try {
      const { createBlankPdf } = await import("../pdfTemplates");
      const { bytes } = await createBlankPdf(pageSizeToPoints(size));
      openGeneratedDocument({
        bytes,
        markDirty: true,
        name: "Untitled.pdf",
      });
    } catch {
      showNotice("Could not create a new document.", { tone: "danger" });
    }
  }

  async function createCornellNoteForDocument(documentId: string) {
    if (shellLockedRef.current) {
      return;
    }

    closeTabContextMenu();
    const document = documentsRef.current.find(
      (item) => item.id === documentId,
    );
    if (!document) {
      return;
    }

    try {
      const noteTitle = cornellNoteStem(filenameStem(document.title));
      const { createPdfTemplate } = await import("../pdfTemplates");
      const { bytes } = await createPdfTemplate("a4Cornell");
      openGeneratedDocument({
        bytes,
        initialAnnotations: [cornellTitleAnnotation(noteTitle)],
        markDirty: true,
        name: `${noteTitle}.pdf`,
      });
    } catch {
      showNotice("Could not create a new document.", { tone: "danger" });
    }
  }

  function closeOtherTabs(documentId: string) {
    if (shellLockedRef.current) {
      return;
    }

    closeTabContextMenu();
    void closeDocumentGroup(
      documentsRef.current
        .filter((document) => document.id !== documentId)
        .map((document) => document.id),
      documentId,
    );
  }

  function closeCurrentTab(documentId: string) {
    if (shellLockedRef.current) {
      return;
    }

    closeTabContextMenu();
    void closeDocument(documentId);
  }

  function closeEveryTab() {
    if (shellLockedRef.current) {
      return;
    }

    closeTabContextMenu();
    void closeAllDocuments();
  }

  function closeTabsToRight(documentId: string) {
    if (shellLockedRef.current) {
      return;
    }

    closeTabContextMenu();
    const documentIndex = documentsRef.current.findIndex(
      (document) => document.id === documentId,
    );
    if (documentIndex < 0) {
      return;
    }

    void closeDocumentGroup(
      documentsRef.current
        .slice(documentIndex + 1)
        .map((document) => document.id),
      documentId,
    );
  }

  function closeTabOnMiddleClick(
    event: ReactMouseEvent<HTMLElement>,
    documentId: string,
  ) {
    if (event.button !== 1) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (shellLockedRef.current) {
      return;
    }

    closeTabContextMenu();
    closeNewTabMenu();
    void closeDocument(documentId);
  }

  function suppressMiddleClickAutoscroll(event: ReactMouseEvent<HTMLElement>) {
    if (event.button === 1) {
      event.preventDefault();
    }
  }

  // preventDefault unconditionally, before any state check: skipping it while locked instead falls through to the browser's own drop handling, which navigates the tab to the dropped file and discards every open document.
  function handleDragEnter(event: ReactDragEvent<HTMLElement>) {
    event.preventDefault();
    if (shellLockedRef.current) {
      return;
    }

    if (!canOpenDroppedFiles(fileAdapter) || !isFileDrag(event.dataTransfer)) {
      return;
    }

    setDragActive(true);
  }

  function handleDragOver(event: ReactDragEvent<HTMLElement>) {
    event.preventDefault();
    if (shellLockedRef.current) {
      return;
    }

    if (!canOpenDroppedFiles(fileAdapter) || !isFileDrag(event.dataTransfer)) {
      return;
    }

    event.dataTransfer.dropEffect = "copy";
    setDragActive(true);
  }

  function handleDragLeave(event: ReactDragEvent<HTMLElement>) {
    const nextTarget = event.relatedTarget;
    if (
      nextTarget instanceof Node &&
      event.currentTarget.contains(nextTarget)
    ) {
      return;
    }

    setDragActive(false);
  }

  async function handleDrop(event: ReactDragEvent<HTMLElement>) {
    event.preventDefault();
    if (shellLockedRef.current) {
      return;
    }

    if (!canOpenDroppedFiles(fileAdapter) || !isFileDrag(event.dataTransfer)) {
      return;
    }

    setDragActive(false);

    // Both reads before anything awaits: a drag data store answers only while the drop event is being dispatched.
    const droppedFiles = Array.from(event.dataTransfer.files);
    const droppedDocuments = fileAdapter.pdfDocumentsFromDrop?.(
      event.dataTransfer,
    );

    try {
      const documents =
        (await droppedDocuments) ??
        fileAdapter.pdfDocumentsFromFileInput?.(droppedFiles) ??
        [];
      if (documents.length > 0) {
        cancelCloseConfirmation();
        openHostDocuments(documents);
        return;
      }
    } catch {
      showNotice("Could not open the dropped file(s).", { tone: "danger" });
    }
  }

  async function handleOpenPdfRequest() {
    if (shellLockedRef.current) {
      return;
    }

    closeNewTabMenu();
    warmPdfRuntimeCaches();

    try {
      const result = await fileAdapter.pickPdfDocuments();
      if (result.documents.length > 0) {
        openHostDocuments(result.documents);
        return;
      }

      if (result.useFileInputFallback && fileAdapter.fileInput) {
        fileInputRef.current?.click();
      }
    } catch {
      if (fileAdapter.fileInput) {
        fileInputRef.current?.click();
      }
    }
  }

  async function openPdfDocuments(request?: TabbedAppOpenDocumentRequest) {
    if (!request) {
      await handleOpenPdfRequest();
      return;
    }

    if (request.kind === "template") {
      await createTemplateDocument(request.template);
      return;
    }

    try {
      openSourceDocument(request.source, request.options);
    } catch {
      showNotice("Could not open this file.", { tone: "danger" });
    }
  }

  async function runNewTabMenuAction(action: TabbedAppMenuAction) {
    if (shellLockedRef.current) {
      return;
    }

    closeNewTabMenu();
    try {
      await action.onSelect();
    } catch {
      showNotice("Could not complete that action.", { tone: "danger" });
    }
  }

  const activeDocument = documents.find(
    (document) => document.id === activeDocumentId,
  );
  const secondaryDocument = splitView
    ? documents.find((document) => document.id === secondaryDocumentId)
    : undefined;
  const isMirroredSplit = Boolean(
    secondaryDocument && secondaryDocument.id === activeDocument?.id,
  );
  const visibleDocumentIdSet = new Set(
    panelDocumentIds(activeDocumentId, secondaryDocument?.id ?? null),
  );
  const tabContextMenuDocument = tabContextMenu
    ? documents.find((document) => document.id === tabContextMenu.documentId)
    : null;
  // Filtered against live state, not just the request's own id list: a save through any other path (a tab's own Save button) drops a document from here too, not only the two resolutions this dialog itself offers.
  const saveDestinationDocuments = saveDestinationRequest
    ? documents.filter(
        (document) =>
          saveDestinationRequest.documentIds.includes(document.id) &&
          document.hasUnsavedChanges,
      )
    : [];
  const tabContextMenuIndex = tabContextMenuDocument
    ? documents.findIndex(
        (document) => document.id === tabContextMenuDocument.id,
      )
    : -1;
  // A right-clicked tab is just as available to save/print when it is the secondary panel's document as when it is the primary's - it only needs a live mounted session, which either visible panel has.
  const tabContextMenuDocumentAvailable = Boolean(
    tabContextMenuDocument &&
    visibleDocumentIdSet.has(tabContextMenuDocument.id) &&
    documentRefs.current.has(tabContextMenuDocument.id),
  );
  /* Merged once for all of them, so null and undefined cannot be handled inconsistently per capability. */
  const capabilities: PdfDocumentEditorHostCapabilities = {
    onOpenExternalLink:
      documentOptions.onOpenExternalLink ?? fileAdapter.onOpenExternalLink,
    pickImageFile: documentOptions.pickImageFile ?? fileAdapter.pickImageFile,
    pickMergePdfFile:
      documentOptions.pickMergePdfFile ?? fileAdapter.pickMergePdfFile,
    printTarget: documentOptions.printTarget ?? fileAdapter.printTarget ?? null,
  };
  const tabContextMenuCanSave = tabContextMenuDocument
    ? documentCanSave(tabContextMenuDocument)
    : false;
  const tabContextMenuCanSaveAs = tabContextMenuDocument
    ? documentCanSaveAs(tabContextMenuDocument)
    : false;
  const tabContextMenuCanDownload = tabContextMenuDocument
    ? documentCanDownload(tabContextMenuDocument)
    : false;
  const tabContextMenuCanPrint = Boolean(capabilities.printTarget);
  const tabSeparatorClass = (
    leftId: "home" | string,
    rightId: string | null,
  ) => {
    const isDropTarget =
      tabDragState?.placement === "before"
        ? rightId === tabDragState.targetId
        : leftId === tabDragState?.targetId;
    const isBesideActiveTab =
      (leftId === "home"
        ? activeDocumentId === null
        : activeDocumentId === leftId) ||
      (rightId !== null && activeDocumentId === rightId);

    return [
      "tabbedapp-tab-separator",
      !isDropTarget && isBesideActiveTab
        ? "tabbedapp-tab-separator-hidden"
        : "",
      isDropTarget ? "tabbedapp-tab-separator-drop" : "",
    ]
      .filter(Boolean)
      .join(" ");
  };
  const homeProps = {
    dragActive,
    openPdfDocuments,
    templateActions: TEMPLATE_ACTIONS,
  };
  const showDropPanel = dragActive && Boolean(activeDocument);
  const dirtyDocumentCount = documents.filter(
    (document) => document.hasUnsavedChanges,
  ).length;

  function renderDocumentPanel(
    panelDocument: TabbedAppOpenDocument,
    {
      secondView = false,
      splitDirection: panelSplitDirection,
      splitRatio: panelSplitRatio,
      onSplitRatioChange: panelOnSplitRatioChange,
    }: {
      secondView?: boolean;
      splitDirection?: SplitAxis;
      splitRatio?: number;
      onSplitRatioChange?: Dispatch<SetStateAction<number>>;
    } = {},
  ) {
    return (
      <DocumentTabContent
        document={panelDocument}
        key={panelDocument.id}
        onCloseDocument={closeDocument}
        onBusyChange={handleDocumentBusyChange}
        onDirtyChange={updateDocumentDirtyState}
        onRegisterDocumentRef={registerDocumentRef}
        onSaveTargetChange={updateDocumentSaveTarget}
        onTitleChange={updateDocumentTitle}
        onViewCrash={markDocumentViewCrashed}
        secondView={secondView}
        splitDirection={panelSplitDirection}
        splitRatio={panelSplitRatio}
        onSplitRatioChange={panelOnSplitRatioChange}
        documentOptions={{
          ...documentOptions,
          ...capabilities,
          onPrintHighlightUnderlinesChange: setPrintHighlightUnderlines,
          printHighlightUnderlines,
        }}
      />
    );
  }

  // Capture phase: the document editor inside handles its own pointer events.
  function renderPanel(
    side: PanelSide,
    panelDocument: TabbedAppOpenDocument,
    flexGrow: number,
  ) {
    return (
      <div
        className={`tabbedapp-panel ${
          activePanel === side ? "tabbedapp-panel-active" : ""
        }`}
        onFocusCapture={() => setActivePanel(side)}
        onPointerDownCapture={() => setActivePanel(side)}
        style={{ flexBasis: 0, flexGrow }}
      >
        {renderDocumentPanel(panelDocument)}
      </div>
    );
  }

  // Named so a reader can tell which document the second panel holds without switching to it - the same reason a background tab keeps its own title.
  function renderSecondHeaderTitle() {
    return (
      <span className="tabbedapp-second-header-title truncate">
        {secondaryDocument?.title}
      </span>
    );
  }

  // Shared by both split directions: beside the tab bar for Split Right, capping the second panel for Split Down - one control either way.
  function renderCloseSplitButton() {
    return (
      <button
        aria-label="Close split view"
        className="tabbedapp-split-toggle tabbedapp-tab-button"
        disabled={shellLocked}
        onClick={closeSplitView}
        title="Close split view"
        type="button"
      >
        <X size={16} />
      </button>
    );
  }

  function renderSplitResizer() {
    return (
      <div
        aria-label="Resize split"
        aria-orientation={splitDirection === "row" ? "vertical" : "horizontal"}
        aria-valuemax={splitResizer.ariaValueMax}
        aria-valuemin={splitResizer.ariaValueMin}
        aria-valuenow={splitResizer.ariaValueNow}
        className="split-resizer tabbedapp-panel-resizer"
        onKeyDown={splitResizer.handleKeyDown}
        onPointerDown={splitResizer.handlePointerDown}
        onPointerMove={splitResizer.handlePointerMove}
        onPointerUp={splitResizer.handlePointerUp}
        role="separator"
        tabIndex={shellLocked ? -1 : 0}
      />
    );
  }

  return (
    <main
      className={["tabbedapp-shell", className].filter(Boolean).join(" ")}
      data-busy={shellLocked ? "true" : "false"}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={(event) => void handleDrop(event)}
    >
      <TabbedAppNoticeStack
        notices={notices}
        onDismissNotice={dismissNotice}
        onPauseTimers={pauseNoticeTimers}
        onResumeTimers={resumeNoticeTimers}
      />

      {fileAdapter.fileInput && fileAdapter.pdfDocumentsFromFileInput ? (
        <input
          accept={fileAdapter.fileInput.accept}
          className="tabbedapp-hidden-input"
          multiple={fileAdapter.fileInput.multiple ?? true}
          onChange={handleFileInputChange}
          ref={fileInputRef}
          type="file"
        />
      ) : null}

      <div className="tabbedapp-header-row">
        <div
          className="tabbedapp-header-slot"
          style={
            splitView && splitDirection === "row"
              ? { flexBasis: 0, flexGrow: splitRatio }
              : { flexGrow: 1 }
          }
        >
          <header
            ref={tabbarRef}
            tabIndex={-1}
            className={`tabbedapp-tabbar z-dropdown row end nowrap ${tabDragState ? "tabbedapp-tabbar-dragging" : ""}`}
            onDragOver={handleTabbarDragOver}
            onDrop={handleTabbarDrop}
          >
            <button
              aria-label="Home"
              aria-pressed={activeDocumentId === null}
              className={`tabbedapp-home-tab tabbedapp-tab-button ${
                activeDocumentId === null ? "tabbedapp-tab-button-active" : ""
              }`}
              disabled={shellLocked}
              onClick={selectHome}
              title="Home"
              type="button"
            >
              <Home size={20} />
            </button>
            <nav
              aria-label="Open PDFs"
              className="tabbedapp-tabs row end nowrap"
              ref={tabsNavRef}
            >
              {documents.map((document, index) => (
                <Fragment key={document.id}>
                  <span
                    aria-hidden="true"
                    className={tabSeparatorClass(
                      index === 0 ? "home" : documents[index - 1].id,
                      document.id,
                    )}
                  />
                  <div
                    className={`tabbedapp-document-tab row nowrap ${
                      visibleDocumentIdSet.has(document.id)
                        ? "tabbedapp-tab-button-active"
                        : ""
                    } ${
                      tabDragState?.draggedId === document.id
                        ? "tabbedapp-document-tab-dragging"
                        : ""
                    }`}
                    data-tabbedapp-tab-id={document.id}
                    draggable={!shellLocked}
                    onAuxClick={(event) =>
                      closeTabOnMiddleClick(event, document.id)
                    }
                    onContextMenu={(event) =>
                      openTabContextMenu(event, document.id)
                    }
                    onDragEnd={finishTabDrag}
                    onDragOver={updateTabDragTarget}
                    onDragStart={(event) => startTabDrag(event, document.id)}
                    onDrop={dropTab}
                    onMouseDown={suppressMiddleClickAutoscroll}
                  >
                    <button
                      aria-pressed={visibleDocumentIdSet.has(document.id)}
                      className="tabbedapp-tab-main truncate row nowrap xs grow"
                      disabled={shellLocked}
                      onClick={() => selectDocument(document.id)}
                      title={document.title}
                      type="button"
                    >
                      <span className="tabbedapp-tab-title truncate">
                        {document.title}
                      </span>
                    </button>
                    <button
                      aria-label={`Close ${document.title}`}
                      className={`tabbedapp-tab-close ${
                        document.hasUnsavedChanges
                          ? "tabbedapp-tab-close-dirty"
                          : ""
                      }`}
                      disabled={shellLocked}
                      onClick={() => void closeDocument(document.id)}
                      type="button"
                    >
                      <span className="tabbedapp-tab-dirty-dot dot" />
                      <X className="tabbedapp-tab-close-icon" size={14} />
                    </button>
                  </div>
                </Fragment>
              ))}
              {documents.length > 0 ? (
                <span
                  aria-hidden="true"
                  className={tabSeparatorClass(
                    documents[documents.length - 1].id,
                    null,
                  )}
                />
              ) : null}
            </nav>
            <div className="tabbedapp-tab-list-toggle-group">
              <button
                aria-expanded={tabListMenuOpen}
                aria-haspopup="menu"
                aria-label="List open tabs"
                className="tabbedapp-tab-list-toggle tabbedapp-tab-button"
                disabled={shellLocked || documents.length === 0}
                onClick={toggleTabListMenu}
                title="List open tabs"
                type="button"
              >
                <ChevronDown size={16} />
              </button>
              {tabListMenuOpen ? (
                <div
                  className="panel floating menu z-menu tabbedapp-tab-context-menu tabbedapp-tab-list-menu"
                  onKeyDown={handleMenuKeyDown}
                  role="menu"
                  style={{
                    // x is a distance from the viewport's right edge, not the left one - see clampTabListMenuPosition.
                    right: tabListMenuPosition.x,
                    top: tabListMenuPosition.y,
                  }}
                >
                  {documents.map((document) => (
                    <div
                      className="tabbedapp-tab-list-menu-row"
                      key={document.id}
                      onAuxClick={(event) =>
                        closeTabOnMiddleClick(event, document.id)
                      }
                      onMouseDown={suppressMiddleClickAutoscroll}
                    >
                      <button
                        aria-current={visibleDocumentIdSet.has(document.id)}
                        className="menu-item tabbedapp-tab-list-menu-item"
                        disabled={shellLocked}
                        onClick={() => selectDocumentFromTabList(document.id)}
                        role="menuitem"
                        type="button"
                      >
                        <span className="tabbedapp-tab-list-menu-item-title truncate">
                          {document.title}
                        </span>
                      </button>
                      <button
                        aria-label={`Close ${document.title}`}
                        className={`tabbedapp-tab-close ${
                          document.hasUnsavedChanges
                            ? "tabbedapp-tab-close-dirty"
                            : ""
                        }`}
                        disabled={shellLocked}
                        onClick={() => void closeDocument(document.id)}
                        role="menuitem"
                        type="button"
                      >
                        <span className="tabbedapp-tab-dirty-dot dot" />
                        <X className="tabbedapp-tab-close-icon" size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="tabbedapp-tabbar-actions row end nowrap xxs">
              {/* Row gets its own second-header slot below; column has no equivalent slot yet, so its close button lives here. */}
              {isMirroredSplit && splitDirection !== "row"
                ? renderCloseSplitButton()
                : null}
              <button
                aria-expanded={newTabMenuOpen}
                aria-haspopup="menu"
                aria-label="New tab"
                className="tabbedapp-new-tab tabbedapp-tab-button"
                disabled={shellLocked}
                onClick={toggleNewTabMenu}
                title="New tab"
                type="button"
              >
                <Plus size={16} />
              </button>
              {newTabMenuOpen ? (
                <div
                  className="panel floating menu z-menu tabbedapp-tab-context-menu tabbedapp-new-tab-menu"
                  onKeyDown={handleMenuKeyDown}
                  role="menu"
                  style={{
                    left: newTabMenuPosition.x,
                    top: newTabMenuPosition.y,
                  }}
                >
                  <button
                    disabled={shellLocked}
                    onClick={() => void handleOpenPdfRequest()}
                    role="menuitem"
                    type="button"
                  >
                    <FolderOpen size={16} />
                    <span>Open PDFs</span>
                  </button>
                  {TEMPLATE_ACTIONS.map(({ kind, label, renderIcon }) => (
                    <button
                      key={kind}
                      disabled={shellLocked}
                      onClick={() => void createTemplateDocument(kind)}
                      role="menuitem"
                      type="button"
                    >
                      {renderIcon(15)}
                      <span>{label}</span>
                    </button>
                  ))}
                  <button
                    disabled={shellLocked}
                    onClick={openNewPageSizeDialog}
                    role="menuitem"
                    type="button"
                  >
                    <Ruler size={15} />
                    <span>New Blank Page, Choose Size…</span>
                  </button>
                  {newTabMenuActions.length > 0 ? (
                    <span className="menu-separator" role="separator" />
                  ) : null}
                  {newTabMenuActions.map((action) => (
                    <button
                      key={action.label}
                      disabled={shellLocked}
                      onClick={() => void runNewTabMenuAction(action)}
                      role="menuitem"
                      type="button"
                    >
                      {action.renderIcon(15)}
                      <span>{action.label}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <span
              aria-hidden="true"
              className="tabbedapp-tabbar-divider tabbedapp-tabbar-divider-end"
            />
            {/* Kept apart from the tab-management cluster: always present, since a reader with unsaved work in a tab they are not looking at is exactly who needs to find this, not just who has just used it. */}
            <button
              aria-label={
                dirtyDocumentCount > 0
                  ? `Save all (${dirtyDocumentCount} unsaved)`
                  : "Save all"
              }
              className="tabbedapp-save-all tabbedapp-tab-button"
              disabled={shellLocked || dirtyDocumentCount === 0}
              onClick={() => void saveDocuments()}
              title="Save all (Ctrl+Shift+S)"
              type="button"
            >
              <SaveAll size={16} />
            </button>
          </header>
        </div>
        {splitView && splitDirection === "row" ? (
          <>
            {/* A fixed-width spacer, not a border: the same width as renderSplitResizer() below is what keeps this line aligned with the page separator regardless of the split ratio. */}
            <div
              aria-hidden="true"
              className="split-resizer tabbedapp-header-divider"
            />
            <div
              className="tabbedapp-header-slot"
              style={{ flexBasis: 0, flexGrow: 1 - splitRatio }}
            >
              <div className="tabbedapp-second-header tabbedapp-second-header--row row nowrap">
                {renderSecondHeaderTitle()}
                {renderCloseSplitButton()}
              </div>
            </div>
          </>
        ) : null}
      </div>

      <section className="tabbedapp-content">
        {activeDocument ? (
          /* One document in both panels must stay one TabbedAppDocument: mounting it twice would give each panel its own bytes and undo history. */
          secondaryDocument && secondaryDocument.id === activeDocument.id ? (
            // Controlled by the shell's own splitRatio: this is the only resizer rendered for a mirrored split, so without this the header row above it (sized off the same state) never follows.
            renderDocumentPanel(activeDocument, {
              secondView: true,
              splitDirection,
              splitRatio,
              onSplitRatioChange: setSplitRatio,
            })
          ) : secondaryDocument ? (
            <div
              className={`tabbedapp-panels ${
                splitDirection === "column" ? "tabbedapp-panels-column" : ""
              }`}
            >
              {renderPanel("left", activeDocument, splitRatio)}
              {renderSplitResizer()}
              {splitDirection === "column" ? (
                <div className="tabbedapp-second-header tabbedapp-second-header--column row nowrap">
                  {renderSecondHeaderTitle()}
                  {renderCloseSplitButton()}
                </div>
              ) : null}
              {renderPanel("right", secondaryDocument, 1 - splitRatio)}
            </div>
          ) : (
            renderDocumentPanel(activeDocument)
          )
        ) : (
          (renderHome?.(homeProps) ?? null)
        )}
      </section>

      {tabContextMenu && tabContextMenuDocument ? (
        <div
          className="panel floating menu z-menu tabbedapp-tab-context-menu"
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={handleMenuKeyDown}
          role="menu"
          style={{ left: tabContextMenu.x, top: tabContextMenu.y }}
        >
          <button
            disabled={shellLocked}
            onClick={() => void copyTabFilename(tabContextMenuDocument.id)}
            role="menuitem"
            type="button"
          >
            <Copy size={16} />
            <span>Copy filename</span>
          </button>
          <button
            disabled={shellLocked || !tabContextMenuDocumentAvailable}
            onClick={() => openRenameDialog(tabContextMenuDocument.id)}
            role="menuitem"
            type="button"
          >
            <Pencil size={16} />
            <span>Rename file...</span>
          </button>
          <button
            disabled={shellLocked}
            onClick={() =>
              void createCornellNoteForDocument(tabContextMenuDocument.id)
            }
            role="menuitem"
            type="button"
          >
            <PanelsLeftBottom size={16} />
            <span>Create A4 Cornell note for file</span>
          </button>
          <span className="menu-separator" role="separator" />
          {tabContextMenuCanSave ? (
            <button
              disabled={shellLocked || !tabContextMenuDocumentAvailable}
              onClick={() =>
                void runDocumentCommand(tabContextMenuDocument.id, "save")
              }
              role="menuitem"
              type="button"
            >
              <Save size={16} />
              <span>Save</span>
            </button>
          ) : null}
          {tabContextMenuCanSaveAs ? (
            <button
              disabled={shellLocked || !tabContextMenuDocumentAvailable}
              onClick={() =>
                void runDocumentCommand(tabContextMenuDocument.id, "saveAs")
              }
              role="menuitem"
              type="button"
            >
              <SavePlus size={16} />
              <span>Save As...</span>
            </button>
          ) : null}
          {tabContextMenuCanDownload ? (
            <button
              disabled={shellLocked || !tabContextMenuDocumentAvailable}
              onClick={() =>
                void runDocumentCommand(
                  tabContextMenuDocument.id,
                  "downloadCopy",
                )
              }
              role="menuitem"
              type="button"
            >
              <Download size={16} />
              <span>Download a copy</span>
            </button>
          ) : null}
          {tabContextMenuCanPrint ? (
            <button
              disabled={shellLocked || !tabContextMenuDocumentAvailable}
              onClick={() =>
                void runDocumentCommand(tabContextMenuDocument.id, "print")
              }
              role="menuitem"
              type="button"
            >
              <Printer size={16} />
              <span>Print</span>
            </button>
          ) : null}
          <span className="menu-separator" role="separator" />
          <button
            disabled={shellLocked}
            onClick={() => openSplit("row", tabContextMenuDocument.id)}
            role="menuitem"
            type="button"
          >
            <Columns2 size={16} />
            <span>Split Right</span>
          </button>
          <button
            disabled={shellLocked}
            onClick={() => openSplit("column", tabContextMenuDocument.id)}
            role="menuitem"
            type="button"
          >
            <Rows2 size={16} />
            <span>Split Down</span>
          </button>
          <span className="menu-separator" role="separator" />
          <button
            disabled={shellLocked}
            onClick={() => closeCurrentTab(tabContextMenuDocument.id)}
            role="menuitem"
            type="button"
          >
            <X size={16} />
            <span>Close tab</span>
          </button>
          <button
            disabled={shellLocked || documents.length <= 1}
            onClick={() => closeOtherTabs(tabContextMenuDocument.id)}
            role="menuitem"
            type="button"
          >
            <Layers size={16} />
            <span>Close other tabs</span>
          </button>
          <button
            disabled={
              shellLocked || tabContextMenuIndex >= documents.length - 1
            }
            onClick={() => closeTabsToRight(tabContextMenuDocument.id)}
            role="menuitem"
            type="button"
          >
            <ChevronsRight size={16} />
            <span>Close tabs to the right</span>
          </button>
          <button
            disabled={shellLocked || documents.length === 0}
            onClick={closeEveryTab}
            role="menuitem"
            type="button"
          >
            <Layers size={16} />
            <span>Close all tabs</span>
          </button>
        </div>
      ) : null}

      {closeConfirmation ? (
        <div
          className="backdrop z-modal tabbedapp-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && closeConfirmation) {
              resolveCloseConfirmation("cancel");
            }
          }}
        >
          <CloseDocumentsDialog
            key={closeConfirmation.requestId}
            focusFallbackRef={tabbarRef}
            request={closeConfirmation}
            onCancel={() => resolveCloseConfirmation("cancel")}
            onDiscard={() => resolveCloseConfirmation("discard")}
            onSave={() => resolveCloseConfirmation("save")}
          />
        </div>
      ) : null}

      {saveDestinationDocuments.length > 0 ? (
        <div
          className="backdrop z-modal tabbedapp-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setSaveDestinationRequest(null);
            }
          }}
        >
          <SaveDestinationDialog
            documents={saveDestinationDocuments}
            focusFallbackRef={tabbarRef}
            onCancel={() => setSaveDestinationRequest(null)}
            onSaveAs={(documentId) =>
              void resolveSaveDestinationForDocument(documentId)
            }
          />
        </div>
      ) : null}

      {renameDialog ? (
        <div
          className="backdrop z-modal tabbedapp-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setRenameDialog(null);
            }
          }}
        >
          <form
            aria-labelledby={renameDialogTitleId}
            aria-modal="true"
            className="panel floating dialog tabbedapp-modal-surface tabbedapp-rename-dialog"
            onSubmit={(event) => {
              event.preventDefault();
              void submitRenameDialog();
            }}
            ref={renameDialogRef}
            role="dialog"
          >
            <h2 className="dialog-title" id={renameDialogTitleId}>
              Rename file
            </h2>
            <label className="field">
              <span className="field-label">Filename</span>
              <input
                autoFocus
                value={renameDialog.value}
                onChange={(event) =>
                  setRenameDialog((current) =>
                    current
                      ? { ...current, value: event.target.value }
                      : current,
                  )
                }
              />
            </label>
            <div className="dialog-actions">
              <button
                className=""
                type="button"
                onClick={() => setRenameDialog(null)}
              >
                Cancel
              </button>
              <button className="primary" type="submit">
                Save
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {newPageSizeDialogOpen ? (
        <PageSizeDialog
          backdropClassName="z-modal tabbedapp-modal-backdrop"
          confirmLabel="Create"
          initialSize={{ widthMm: 210, heightMm: 297 }}
          onCancel={() => setNewPageSizeDialogOpen(false)}
          onConfirm={(size) => void createBlankDocumentOfSize(size)}
          title="New blank page"
        />
      ) : null}

      {showDropPanel ? (
        <div className="backdrop z-top tabbedapp-modal-backdrop tabbedapp-drop-backdrop">
          <div
            aria-live="polite"
            className="panel floating tabbedapp-modal-surface tabbedapp-drop-card row nowrap md"
            role="status"
          >
            <FolderOpen size={20} />
            <span>Drop PDFs to open</span>
          </div>
        </div>
      ) : null}
    </main>
  );
});

function CloseDocumentsDialog({
  focusFallbackRef,
  onCancel,
  onDiscard,
  onSave,
  request,
}: {
  focusFallbackRef: RefObject<HTMLElement | null>;
  onCancel: () => void;
  onDiscard: () => void;
  onSave: () => void;
  request: TabbedAppCloseDocumentsRequest;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement | null>(null);
  useFocusTrap(dialogRef, true, focusFallbackRef);
  const dirtyDocuments = request.documents.filter(
    (document) => document.hasUnsavedChanges,
  );
  const hiddenDirtyCount = Math.max(0, dirtyDocuments.length - 4);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onCancel();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel]);

  return (
    <section
      aria-labelledby={titleId}
      aria-modal="true"
      className="panel floating dialog tabbedapp-modal-surface tabbedapp-file-list-dialog tabbedapp-close-dialog"
      ref={dialogRef}
      role="dialog"
    >
      <h2 className="dialog-title" id={titleId}>
        There are unsaved changes
      </h2>
      <p className="dialog-body">The following file(s) have unsaved changes:</p>
      {dirtyDocuments.length > 0 ? (
        <ul aria-label="Unsaved PDFs">
          {dirtyDocuments.slice(0, 4).map((document) => (
            <li className="truncate" key={document.id}>
              {document.title}
            </li>
          ))}
          {hiddenDirtyCount > 0 ? (
            <li className="truncate">
              {hiddenDirtyCount} more PDF
              {hiddenDirtyCount === 1 ? "" : "s"}
            </li>
          ) : null}
        </ul>
      ) : null}
      {request.canSaveChanges ? null : (
        <p className="dialog-body">
          These can&rsquo;t be saved from here. To keep the changes, choose
          Cancel, then Download a copy.
        </p>
      )}
      <div className="dialog-actions">
        <button
          autoFocus={!request.canSaveChanges}
          className=""
          onClick={onCancel}
          type="button"
        >
          Cancel
        </button>
        <button className="danger-outline" onClick={onDiscard} type="button">
          Discard changes
        </button>
        {request.canSaveChanges ? (
          <button autoFocus className="primary" onClick={onSave} type="button">
            Save changes
          </button>
        ) : null}
      </div>
    </section>
  );
}

function SaveDestinationDialog({
  documents,
  focusFallbackRef,
  onCancel,
  onSaveAs,
}: {
  documents: TabbedAppOpenDocument[];
  focusFallbackRef: RefObject<HTMLElement | null>;
  onCancel: () => void;
  onSaveAs: (documentId: string) => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement | null>(null);
  useFocusTrap(dialogRef, true, focusFallbackRef);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onCancel();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel]);

  return (
    <section
      aria-labelledby={titleId}
      aria-modal="true"
      className="panel floating dialog tabbedapp-modal-surface tabbedapp-file-list-dialog"
      ref={dialogRef}
      role="dialog"
    >
      <h2 className="dialog-title" id={titleId}>
        Choose where to save
      </h2>
      <p className="dialog-body">
        These don&rsquo;t have a file of their own to save back to yet:
      </p>
      <ul aria-label="Files needing a save location">
        {documents.map((document) => (
          <li
            className="tabbedapp-save-destination-row row nowrap"
            key={document.id}
          >
            <span className="truncate">{document.title}</span>
            <button
              className="compact"
              disabled={!documentCanSaveAs(document)}
              onClick={() => onSaveAs(document.id)}
              type="button"
            >
              Save as...
            </button>
          </li>
        ))}
      </ul>
      <div className="dialog-actions">
        <button autoFocus onClick={onCancel} type="button">
          Cancel
        </button>
      </div>
    </section>
  );
}

function DocumentTabContent({
  document,
  onBusyChange,
  onCloseDocument,
  onDirtyChange,
  onRegisterDocumentRef,
  onSaveTargetChange,
  onSplitRatioChange,
  onTitleChange,
  onViewCrash,
  secondView,
  splitDirection,
  splitRatio,
  documentOptions,
}: {
  document: TabbedAppOpenDocument;
  onBusyChange: (
    documentId: string,
    busy: boolean,
    operation?: DocumentBusyOperation,
  ) => void;
  onCloseDocument: (
    documentId: string,
    options?: { skipConfirm?: boolean },
  ) => Promise<boolean>;
  onDirtyChange: (documentId: string, hasUnsavedChanges: boolean) => void;
  onRegisterDocumentRef: (
    documentId: string,
  ) => RefCallback<TabbedAppDocumentHandle>;
  onSaveTargetChange: (documentId: string, change: PdfSaveTargetChange) => void;
  onSplitRatioChange?: Dispatch<SetStateAction<number>>;
  onTitleChange: (documentId: string, title: string) => void;
  onViewCrash: (documentId: string) => void;
  secondView?: boolean;
  splitDirection?: SplitAxis;
  splitRatio?: number;
  documentOptions: TabbedAppDocumentOptions;
}) {
  const handleDirtyChange = useCallback(
    (hasUnsavedChanges: boolean) =>
      onDirtyChange(document.id, hasUnsavedChanges),
    [document.id, onDirtyChange],
  );
  const handleTitleChange = useCallback(
    (title: string) => onTitleChange(document.id, title),
    [document.id, onTitleChange],
  );
  const handleBusyChange = useCallback(
    (busy: boolean, operation?: DocumentBusyOperation) =>
      onBusyChange(document.id, busy, operation),
    [document.id, onBusyChange],
  );
  const handleSaveTargetChange = useCallback(
    (change: PdfSaveTargetChange) => onSaveTargetChange(document.id, change),
    [document.id, onSaveTargetChange],
  );
  const handleClose = useCallback(
    () => void onCloseDocument(document.id, { skipConfirm: true }),
    [document.id, onCloseDocument],
  );
  // Not handleClose: the editor calls that only once it has confirmed discarding, and a crashed view confirms nothing.
  const handleViewCrash = useCallback(
    () => onViewCrash(document.id),
    [document.id, onViewCrash],
  );

  return (
    <DocumentPaneErrorBoundary onViewCrash={handleViewCrash}>
      <Suspense
        fallback={
          <div className="tabbedapp-document-pane tabbedapp-document-pane-loading">
            Loading…
          </div>
        }
      >
        <TabbedAppDocument
          className="tabbedapp-document-pane"
          enableGlobalShortcuts
          enableWheelZoom
          initialSession={document.session}
          manageDocumentTitle={false}
          confirmDiscardChanges={documentOptions.confirmDiscardChanges}
          onClose={handleClose}
          onBusyChange={handleBusyChange}
          onDirtyChange={handleDirtyChange}
          onDocumentTitleChange={handleTitleChange}
          onSaveTargetChange={handleSaveTargetChange}
          onOpenExternalLink={documentOptions.onOpenExternalLink}
          pickImageFile={documentOptions.pickImageFile}
          pickMergePdfFile={documentOptions.pickMergePdfFile}
          onPrintHighlightUnderlinesChange={
            documentOptions.onPrintHighlightUnderlinesChange
          }
          printHighlightUnderlines={documentOptions.printHighlightUnderlines}
          printTarget={documentOptions.printTarget}
          ref={onRegisterDocumentRef(document.id)}
          secondView={secondView}
          splitDirection={splitDirection}
          splitRatio={splitRatio}
          onSplitRatioChange={onSplitRatioChange}
          allowEditing={documentOptions.allowEditing ?? true}
          allowImageAnnotations={documentOptions.allowImageAnnotations}
          showCloseButton={false}
          source={document.source}
        />
      </Suspense>
    </DocumentPaneErrorBoundary>
  );
}

// Mirrors updateDocumentTitle's own cleaning and guard: a parked tab's session comes from the same untrusted filename source (a host's Save As result, or the file itself) as a mounted one's onTitleChange, so it needs the same character rules and the same refusal to adopt an empty title or one that collides with the product's own name.
function sanitizedSessionTitle(
  fileName: string,
  fallbackTitle: string,
): string {
  const cleanedTitle = cleanDocumentTitle(fileName);
  return cleanedTitle && cleanedTitle !== PRODUCT_NAME
    ? cleanedTitle
    : fallbackTitle;
}

function applySessionToDocument(
  document: TabbedAppOpenDocument,
  session: SensitiveTabbedAppDocumentSession,
): TabbedAppOpenDocument {
  return {
    ...document,
    fileKey: session.fileKey ?? document.fileKey,
    hasUnsavedChanges: session.hasUnsavedChanges,
    session,
    source: {
      kind: "bytes",
      fileKey: session.fileKey ?? document.source.fileKey,
      saveTarget:
        session.readOnlyReason &&
        session.editingEnabled &&
        !session.unlockedOriginal
          ? null
          : (session.saveTarget ?? document.source.saveTarget ?? null),
      downloadTarget:
        session.downloadTarget ?? document.source.downloadTarget ?? null,
      saveAsTarget:
        session.saveAsTarget ?? document.source.saveAsTarget ?? null,
      bytes: session.pdfBytes,
      name: session.fileName,
      sourceId: session.sourceId,
    },
    title: sanitizedSessionTitle(session.fileName, document.title),
  };
}

function documentCanSave(document: TabbedAppOpenDocument) {
  return documentCanSaveAs(document) || Boolean(documentSaveTarget(document));
}

function documentCanSaveAs(document: TabbedAppOpenDocument) {
  return Boolean(documentSaveAsTarget(document));
}

function documentCanDownload(document: TabbedAppOpenDocument) {
  return Boolean(
    document.session?.downloadTarget ?? document.source.downloadTarget,
  );
}

function documentSaveTarget(document: TabbedAppOpenDocument) {
  return document.session?.saveTarget ?? document.source.saveTarget ?? null;
}

function documentSaveAsTarget(document: TabbedAppOpenDocument) {
  return document.session?.saveAsTarget ?? document.source.saveAsTarget ?? null;
}

function nextDocumentId(name: string, nextDocumentIdRef: { current: number }) {
  nextDocumentIdRef.current += 1;
  return `web:${nextDocumentIdRef.current}:${name}`;
}

function panelDocumentIds(left: string | null, right: string | null) {
  return [...new Set([left, right])].filter((id): id is string => id !== null);
}

function isFileDrag(dataTransfer: DataTransfer) {
  return Array.from(dataTransfer.types).includes("Files");
}

function canOpenDroppedFiles(fileAdapter: TabbedAppHostAdapter) {
  return Boolean(
    fileAdapter.pdfDocumentsFromDrop || fileAdapter.pdfDocumentsFromFileInput,
  );
}

// A title is a filename, so it is untrusted: a document opened through the imperative API is titled from `source.name` before the core sees it, so the character rules have to be applied on this side too.
function cleanDocumentTitle(title: string) {
  return displayableFileName(title.replace(/^\*/, ""));
}

function filenameStem(title: string) {
  const filename = cleanDocumentTitle(title).split(/[\\/]/).pop() ?? title;
  const extensionStart = filename.lastIndexOf(".");
  return extensionStart > 0 ? filename.slice(0, extensionStart) : filename;
}

function cornellNoteStem(stem: string) {
  return `NOTE - ${stem}`;
}

function cornellTitleAnnotation(text: string): PdfAnnotation {
  const titleLineHeight = 14 * 1.25;
  const titleHeight = titleLineHeight * 3 + 4;

  return {
    id: crypto.randomUUID(),
    kind: "freeText",
    pageIndex: 0,
    rect: {
      x1: CORNELL_CONTENT_BOUNDS.left,
      y1: CORNELL_CONTENT_BOUNDS.titleTop - titleHeight,
      x2: CORNELL_CONTENT_BOUNDS.right,
      y2: CORNELL_CONTENT_BOUNDS.titleTop,
    },
    text,
    fontSize: 14,
    color: [0.09, 0.11, 0.11],
    opacity: 1,
    layoutWidth: CORNELL_CONTENT_BOUNDS.titleWidth,
  };
}

// The callback is mirrored in a ref, not listed as a dependency: the shell's close handlers are inline, so depending on one re-subscribes every render.
function useDismissOnOutsidePress(
  open: boolean,
  insideSelector: string,
  dismiss: () => void,
) {
  const dismissRef = useLatestRef(dismiss);
  useEffect(() => {
    if (!open) {
      return;
    }

    function handlePointerDown(event: Event) {
      const target = event.target;
      if (target instanceof Element && target.closest(insideSelector)) {
        return;
      }

      dismissRef.current();
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        dismissRef.current();
      }
    }

    function handleResize() {
      dismissRef.current();
    }

    // A wheel turn outside scrolls or zooms what the menu was opened over.
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("wheel", handlePointerDown, {
      capture: true,
      passive: true,
    });
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("wheel", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleResize);
    };
  }, [open, insideSelector, dismissRef]);
}

function clampContextMenuPosition(x: number, y: number) {
  return clampMenuPosition(x, y, 256, 172);
}

function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
  if (
    event.key !== "ArrowDown" &&
    event.key !== "ArrowUp" &&
    event.key !== "Home" &&
    event.key !== "End"
  ) {
    return;
  }

  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)',
    ),
  );
  if (items.length === 0) {
    return;
  }

  event.preventDefault();
  const currentIndex = items.indexOf(
    document.activeElement as HTMLButtonElement,
  );
  const nextIndex =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : event.key === "ArrowDown"
          ? currentIndex < 0
            ? 0
            : (currentIndex + 1) % items.length
          : currentIndex < 0
            ? items.length - 1
            : (currentIndex - 1 + items.length) % items.length;
  items[nextIndex].focus();
}

function clampMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
) {
  const margin = 8;
  return {
    x: Math.max(margin, Math.min(x, window.innerWidth - menuWidth - margin)),
    y: Math.max(margin, Math.min(y, window.innerHeight - menuHeight - margin)),
  };
}

// The tab-list toggle lives at the bar's own right edge, so this menu opens right-edge anchored rather than left-anchored like the others: positioned with CSS `right`, not `left`, its own right edge lands exactly on the button's regardless of the menu's actual max-content width - clampMenuPosition's left-anchored math would leave a gap sized to however far that width falls short of its own assumed maximum. `right`'s returned x is a distance from the viewport's right edge, not the left one.
function clampTabListMenuPosition(buttonRight: number, y: number) {
  const margin = 8;
  const menuMaxWidth = 352; // matches .tabbedapp-tab-list-menu's own max-width
  const menuMaxHeight = 352; // matches .tabbedapp-tab-list-menu's own max-height
  const rawRight = window.innerWidth - buttonRight;
  return {
    x: Math.max(
      margin,
      Math.min(rawRight, window.innerWidth - menuMaxWidth - margin),
    ),
    y: Math.max(
      margin,
      Math.min(y, window.innerHeight - menuMaxHeight - margin),
    ),
  };
}
