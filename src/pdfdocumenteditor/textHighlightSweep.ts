import type { TextHitRect } from "./pagePointerGeometry";

// A highlight-tool drag that leaves the page it started on and carries on over another: from the character it started at (the anchor) to the one nearest the pointer on the page now under it (the focus). Each page it covers gets its own highlight, and the pages between are covered whole.
export type TextHighlightSweep = {
  anchorPage: number;
  anchorIndex: number;
  focusPage: number;
  // The focus character on the focus page. It can be -1 (the pointer is above all of a following page's text, so none of it is covered) or that page's character count (below all of an earlier page's text).
  focusIndex: number;
};

// The inclusive run of character indices the sweep covers on one page, given how many characters that page's text layer has, or null when it covers none of it.
export function sweepRangeOnPage(
  sweep: TextHighlightSweep,
  pageIndex: number,
  segmentCount: number,
): { start: number; end: number } | null {
  const last = segmentCount - 1;
  const forward = sweep.focusPage > sweep.anchorPage;
  const low = Math.min(sweep.anchorPage, sweep.focusPage);
  const high = Math.max(sweep.anchorPage, sweep.focusPage);
  if (segmentCount <= 0 || pageIndex < low || pageIndex > high) {
    return null;
  }

  let start = 0;
  let end = last;
  if (pageIndex === sweep.anchorPage) {
    if (forward) {
      start = sweep.anchorIndex;
    } else {
      end = sweep.anchorIndex;
    }
  } else if (pageIndex === sweep.focusPage) {
    if (forward) {
      end = Math.min(last, sweep.focusIndex);
    } else {
      start = Math.max(0, sweep.focusIndex);
    }
  }

  return start <= end ? { start, end } : null;
}

// The focus character for a pointer at `point` (viewport coordinates of the focus page): the character under or beside it on its line, otherwise, sweeping forward, the last one above it, or sweeping backward, the first one below it.
export function sweepFocusIndex(
  point: { x: number; y: number },
  hitRects: TextHitRect[],
  forward: boolean,
  lineTolerance = 24,
) {
  let onLine: TextHitRect | null = null;
  let onLineDistance = Number.POSITIVE_INFINITY;
  for (const hit of hitRects) {
    const rect = hit.viewportRect;
    const dy =
      point.y < rect.y
        ? rect.y - point.y
        : point.y > rect.y + rect.height
          ? point.y - (rect.y + rect.height)
          : 0;
    if (dy > lineTolerance) {
      continue;
    }
    const dx =
      point.x < rect.x
        ? rect.x - point.x
        : point.x > rect.x + rect.width
          ? point.x - (rect.x + rect.width)
          : 0;
    const distance = dy * 1000 + dx;
    if (distance < onLineDistance) {
      onLine = hit;
      onLineDistance = distance;
    }
  }
  if (onLine) {
    return onLine.index;
  }

  if (forward) {
    let index = -1;
    for (const hit of hitRects) {
      if (hit.viewportRect.y + hit.viewportRect.height <= point.y) {
        index = Math.max(index, hit.index);
      }
    }
    return index;
  }

  let index = hitRects.length;
  for (const hit of hitRects) {
    if (hit.viewportRect.y >= point.y) {
      index = Math.min(index, hit.index);
    }
  }
  return index;
}
