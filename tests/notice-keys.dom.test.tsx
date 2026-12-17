import assert from "node:assert/strict";
import { test } from "node:test";
import { act, renderHook } from "@testing-library/react";
import { useTabbedAppNotices } from "../src/tabbedapp/useTabbedAppNotices";

// A failed save used to raise its error and then, separately, how it ended (saved elsewhere, cancelled): two notices for one event.
test("a notice raised with the same key replaces the earlier one", () => {
  const { result } = renderHook(() => useTabbedAppNotices());

  act(() => {
    result.current.showNotice("Could not save.", {
      key: "save-1",
      tone: "danger",
      durationMs: null,
    });
  });
  act(() => {
    result.current.showNotice("Could not save. Saved to a new file instead.", {
      key: "save-1",
      tone: "warning",
      durationMs: null,
    });
  });

  assert.deepEqual(
    result.current.notices.map(({ message, tone }) => ({ message, tone })),
    [
      {
        message: "Could not save. Saved to a new file instead.",
        tone: "warning",
      },
    ],
  );
});

test("notices with different keys, or none, still stack", () => {
  const { result } = renderHook(() => useTabbedAppNotices());

  act(() => {
    result.current.showNotice("First document failed.", { key: "save-1" });
    result.current.showNotice("Second document failed.", { key: "save-2" });
    result.current.showNotice("Unrelated.");
  });

  assert.equal(result.current.notices.length, 3);
});
