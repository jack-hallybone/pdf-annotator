import type { PageRenderPriority } from "./types";

/* Priority is a scheduling hint and must never be a render-effect dependency: crossing a page boundary re-ranks three pages, and the cleanups that follow blank every visible canvas for two frames. */

/** `run` is a no-op once started or cancelled, so promotion is safe. */
export type PendingPageTask = {
  cancel: () => void;
  run: () => void;
};

/** "whenNear" waits for promotePendingPageTasks alone: work the reader scrolled past is not worth starting until its page comes back into reach. */
export type PageTaskPriority = PageRenderPriority | "whenNear";

function schedulePriorityTask(
  priority: PageTaskPriority,
  task: () => void | Promise<void>,
) {
  if (priority === "whenNear") {
    return () => undefined;
  }

  if (priority === "visible") {
    void task();
    return () => undefined;
  }

  if (priority === "near") {
    const timeout = window.setTimeout(() => void task(), 0);
    return () => window.clearTimeout(timeout);
  }

  if (window.requestIdleCallback && window.cancelIdleCallback) {
    const handle = window.requestIdleCallback(() => void task(), {
      timeout: 1200,
    });
    return () => window.cancelIdleCallback(handle);
  }

  const timeout = window.setTimeout(() => void task(), 180);
  return () => window.clearTimeout(timeout);
}

/** A cancelled task is deregistered, so a later promotion cannot resurrect torn-down work. */
export function schedulePromotableTask(
  pending: Set<PendingPageTask>,
  priority: PageTaskPriority,
  task: () => void | Promise<void>,
) {
  let settled = false;
  const entry: PendingPageTask = {
    cancel: () => undefined,
    run: () => undefined,
  };

  const start = () => {
    if (settled) {
      return;
    }
    settled = true;
    pending.delete(entry);
    void task();
  };

  const cancelScheduled = schedulePriorityTask(priority, start);
  entry.cancel = cancelScheduled;
  entry.run = () => {
    cancelScheduled();
    start();
  };

  // "visible" runs synchronously above, so the task may already have started.
  if (!settled) {
    pending.add(entry);
  }

  return () => {
    settled = true;
    pending.delete(entry);
    cancelScheduled();
  };
}

/** Every queued task on this page, started now; safe to call repeatedly. */
export function promotePendingPageTasks(pending: Set<PendingPageTask>) {
  for (const entry of [...pending]) {
    entry.run();
  }
}

/* Page renders run at once, across every view. pdf.js works through a document's pages in one worker, and a render cancelled there still finishes the image it is decoding, so every render started is work the next page waits behind: a fast scroll through a document of scanned pages started one for every page it passed, and the page it stopped on waited eight seconds for them. Two keep the worker busy while a finished page paints. */
const PAGE_RENDER_SLOTS = 1;
/* While pages are changing rank (a scroll in progress), a waiting render starts only once ranks have held still this long, or its own page has held its rank for DWELL_MS: a page a fast scroll flies past is out of reach sooner and never starts, while one that stays on screen through a slow scroll still does. */
const SETTLE_MS = 80;
const DWELL_MS = 250;
const PRIORITY_RANK: Record<PageRenderPriority, number> = {
  visible: 0,
  near: 1,
  idle: 2,
};

type RenderSlotWaiter = {
  priority: () => PageRenderPriority;
  /** Its priority when last looked at, and since when it has held it. */
  rank: PageRenderPriority;
  since: number;
  start: () => void;
};

let renderSlotsInUse = 0;
const renderSlotWaiters: RenderSlotWaiter[] = [];
let lastRankChange = Number.NEGATIVE_INFINITY;
let pumpQueued = false;
let pumpTimer: number | null = null;

/** Called whenever a page's render priority changes, which is what a scroll looks like from here. */
export function notePageRenderPriorityChange() {
  lastRankChange = performance.now();
  queueRenderSlotPump();
}

// After the current task, so every page a single commit asks for is weighed together, not first come first served.
function queueRenderSlotPump() {
  if (!pumpQueued) {
    pumpQueued = true;
    queueMicrotask(pumpRenderSlots);
  }
}

function pumpRenderSlots() {
  pumpQueued = false;
  if (pumpTimer !== null) {
    window.clearTimeout(pumpTimer);
    pumpTimer = null;
  }
  const now = performance.now();
  const settled = now - lastRankChange >= SETTLE_MS;
  while (renderSlotsInUse < PAGE_RENDER_SLOTS) {
    // The page that matters most now, not the one that asked first.
    let best = -1;
    for (let index = 0; index < renderSlotWaiters.length; index += 1) {
      const waiter = renderSlotWaiters[index];
      const rank = waiter.priority();
      if (rank !== waiter.rank) {
        waiter.rank = rank;
        waiter.since = now;
      }
      if (!settled && now - waiter.since < DWELL_MS) {
        continue;
      }
      if (
        best === -1 ||
        PRIORITY_RANK[rank] < PRIORITY_RANK[renderSlotWaiters[best].rank]
      ) {
        best = index;
      }
    }
    if (best === -1) {
      break;
    }
    const [next] = renderSlotWaiters.splice(best, 1);
    next.start();
  }
  if (renderSlotsInUse < PAGE_RENDER_SLOTS && renderSlotWaiters.length) {
    const wait = Math.min(
      SETTLE_MS - (now - lastRankChange),
      ...renderSlotWaiters.map((waiter) => DWELL_MS - (now - waiter.since)),
    );
    pumpTimer = window.setTimeout(pumpRenderSlots, Math.max(wait, 0) + 1);
  }
}

/** Runs `task` once a render slot is free and the pages have stopped moving (see SETTLE_MS), and frees the slot when it settles. `priority` is read whenever a slot frees, to pick which waiting render goes next. The returned function gives up: it drops a render still waiting, and frees the slot of one that started, which the caller cancels. Calling it again does nothing. */
export function runInPageRenderSlot(
  priority: () => PageRenderPriority,
  task: () => Promise<void>,
): () => void {
  let state: "waiting" | "running" | "done" = "waiting";
  const finish = () => {
    if (state === "running") {
      renderSlotsInUse -= 1;
      queueRenderSlotPump();
    }
    state = "done";
  };
  const waiter: RenderSlotWaiter = {
    priority,
    rank: priority(),
    since: performance.now(),
    start: () => {
      state = "running";
      renderSlotsInUse += 1;
      void task().finally(finish);
    },
  };
  renderSlotWaiters.push(waiter);
  queueRenderSlotPump();
  return () => {
    if (state === "waiting") {
      const index = renderSlotWaiters.indexOf(waiter);
      if (index !== -1) {
        renderSlotWaiters.splice(index, 1);
      }
    }
    finish();
  };
}
