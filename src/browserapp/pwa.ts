import { PACKAGE_NAME } from "../packageName";
import type { LocalPdfFileHandle } from "./localFileAccess";

type PwaLaunchParams = {
  files: LocalPdfFileHandle[];
  targetURL?: string;
};

type PwaLaunchQueue = {
  setConsumer: (consumer: (params: PwaLaunchParams) => void) => void;
};

type PwaWindow = Window &
  typeof globalThis & {
    launchQueue?: PwaLaunchQueue;
  };

type PwaFileLaunchHandler = (
  handles: LocalPdfFileHandle[],
) => Promise<void> | void;

let fileLaunchHandler: PwaFileLaunchHandler | null = null;
let launchQueueRegistered = false;
let handoffRegistered = false;
let launchDeliveryQueue = Promise.resolve();
// A launch can fire before the shell calls setPwaFileLaunchHandler - a cold start is exactly when it does - so it waits here until one is set.
const pendingFileLaunches: LocalPdfFileHandle[][] = [];

// Lock names are origin-wide and sibling apps share this origin, so this one carries the package name.
const WINDOW_LOCK = `${PACKAGE_NAME}-window`;

// An update downloads in the background and runs from the next reload: a new worker waiting by then takes over, unless another window of this app is still open on the current version.
async function applyWaitingUpdate() {
  // Asked for before anything else and held until this window closes, so another window's check below always finds this one.
  const locked = new Promise<void>((resolve) => {
    void navigator.locks.request(WINDOW_LOCK, { mode: "shared" }, () => {
      resolve();
      return new Promise(() => {});
    });
  });
  // Asked for at once too, not once the lock is granted: a long boot can hold up the grant, and an update that finished downloading meanwhile must wait for the next reload.
  const waiting = (await navigator.serviceWorker.getRegistration())?.waiting;
  const [navigation] = performance.getEntriesByType(
    "navigation",
  ) as PerformanceNavigationTiming[];
  const reload = navigation?.type === "reload";
  await locked;
  if (
    !waiting ||
    !reload ||
    !navigator.serviceWorker.controller ||
    (await otherWindowOpen(WINDOW_LOCK))
  ) {
    return;
  }
  navigator.serviceWorker.addEventListener(
    "controllerchange",
    () => location.reload(),
    { once: true },
  );
  waiting.postMessage({ type: "SKIP_WAITING" });
}

// This window holds the lock as well, so a second hold is another window's, or for a moment after a reload the page it replaced, which can still be listed after it has gone: a second hold counts only once it has lasted a quarter of a second.
async function otherWindowOpen(
  name: string,
  start = performance.now(),
): Promise<boolean> {
  const holds =
    (await navigator.locks.query()).held?.filter((lock) => lock.name === name)
      .length ?? 0;
  if (holds < 2 || performance.now() - start >= 250) return holds > 1;
  await new Promise((resolve) => setTimeout(resolve, 25));
  return otherWindowOpen(name, start);
}

export function registerBrowserServiceWorker() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) {
    return;
  }
  // The update tests wait for this mark to know the check is over, whichever way it went.
  if (navigator.locks)
    void applyWaitingUpdate()
      .catch(() => undefined)
      .finally(() => performance.mark("update-checked"));

  const register = () => {
    // Registration only: a new worker installs and waits for a reload (applyWaitingUpdate, above) or for every window to close, so the running page keeps the asset set it booted with and a lazy chunk cannot 404 mid-session.
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, {
        scope: import.meta.env.BASE_URL,
        updateViaCache: "none",
      })
      .catch(() => undefined);
  };

  if (document.readyState === "complete") {
    register();
    return;
  }

  window.addEventListener("load", register, { once: true });
  return () => window.removeEventListener("load", register);
}

export function setPwaFileLaunchHandler(handler: PwaFileLaunchHandler) {
  fileLaunchHandler = handler;
  registerLaunchQueueConsumer();
  registerFileHandoff();
  flushPendingFileLaunches();

  return () => {
    if (fileLaunchHandler === handler) {
      fileLaunchHandler = null;
    }
  };
}

function registerLaunchQueueConsumer() {
  const launchQueue = (window as PwaWindow).launchQueue;
  if (!launchQueue || launchQueueRegistered) {
    return;
  }

  launchQueueRegistered = true;
  // One callback per launch, whatever it carries: a launch is either one with every file or, on Windows, one per file, and both shapes just work since nothing here batches them together.
  launchQueue.setConsumer(({ files, targetURL }) => {
    if (files.length > 0) {
      receiveFileLaunch(files);
    }
    // A reference-manager handoff sent to a window already open (see registerFileHandoff).
    receiveHandoffFromUrl(targetURL);
  });
}

// The reference manager beside this app, on the same origin, hands over a library PDF's file handle, so Save writes back to the library's file. It opens this app's URL with ?open=<id> through a plain noopener link, which Chrome sends into the installed app (and, with launch_handler focus-existing, to a window already open, as the launch's targetURL); a window opened with window.open and an opener, as before, never went to the installed app and always became a browser tab. The handle itself then crosses on a BroadcastChannel: this window asks for the id, the reference manager, still open with the handle in memory, answers with it, and this window says it opened it. Nothing is written to a browser store on either side of the handoff, so the app still reaches none (tests/build/shipped-artefact.test.mjs).
const HANDOFF_CHANNEL = "pdf-annotator-handoff";
const HANDOFF_PARAM = "open";
// The reference manager listens before it opens the link, so the first request normally lands; the repeats cover a channel that was not yet listening, and the limit matches how long it waits for "opened".
const HANDOFF_REQUEST_INTERVAL_MS = 1_000;
const HANDOFF_TIMEOUT_MS = 15_000;
const requestedHandoffs = new Set<string>();

function registerFileHandoff() {
  if (handoffRegistered) {
    return;
  }

  handoffRegistered = true;
  receiveHandoffFromUrl(location.href);
}

function receiveHandoffFromUrl(url: string | undefined) {
  if (!url) {
    return;
  }
  let target: URL;
  try {
    target = new URL(url, location.href);
  } catch {
    return;
  }
  const id = target.searchParams.get(HANDOFF_PARAM);
  if (target.origin !== location.origin || !id) {
    return;
  }

  // Off the address now, so a reload or a bookmark does not ask for the same id again.
  const current = new URL(location.href);
  if (current.searchParams.has(HANDOFF_PARAM)) {
    current.searchParams.delete(HANDOFF_PARAM);
    history.replaceState(history.state, "", current);
  }

  requestHandoff(id);
}

function requestHandoff(id: string) {
  // Startup and the launch's targetURL can both name the same id.
  if (requestedHandoffs.has(id) || typeof BroadcastChannel === "undefined") {
    return;
  }
  requestedHandoffs.add(id);

  const channel = new BroadcastChannel(HANDOFF_CHANNEL);
  const ask = () => channel.postMessage({ type: "request", id });
  const repeat = window.setInterval(ask, HANDOFF_REQUEST_INTERVAL_MS);
  const finish = () => {
    window.clearInterval(repeat);
    window.clearTimeout(timeout);
    channel.close();
  };
  const timeout = window.setTimeout(finish, HANDOFF_TIMEOUT_MS);

  channel.onmessage = (event: MessageEvent) => {
    const data = event.data as {
      type?: unknown;
      id?: unknown;
      handle?: unknown;
    } | null;
    if (data?.type !== "handle" || data.id !== id || !data.handle) {
      return;
    }
    // The first answer only: the channel closes with it.
    channel.postMessage({ type: "opened", id });
    finish();
    // Checked when read, as every launch's handles are.
    receiveFileLaunch([data.handle as LocalPdfFileHandle]);
  };
  ask();
}

function receiveFileLaunch(files: LocalPdfFileHandle[]) {
  if (!fileLaunchHandler) {
    pendingFileLaunches.push(files);
    return;
  }

  enqueueFileLaunch(files);
}

function flushPendingFileLaunches() {
  if (!fileLaunchHandler) {
    return;
  }

  for (const handles of pendingFileLaunches.splice(0)) {
    enqueueFileLaunch(handles);
  }
}

function enqueueFileLaunch(handles: LocalPdfFileHandle[]) {
  launchDeliveryQueue = launchDeliveryQueue.then(() =>
    deliverFileLaunch(handles),
  );
}

async function deliverFileLaunch(handles: LocalPdfFileHandle[]) {
  try {
    await fileLaunchHandler?.(handles);
  } catch {
    // The handler reports its own failures; this only keeps a rejected delivery from breaking the queue for the next one.
  }
}
