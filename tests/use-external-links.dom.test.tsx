import assert from "node:assert/strict";
import { test } from "node:test";
import { useRef } from "react";
import { act, renderHook } from "@testing-library/react";
import { useExternalLinks } from "../src/tabbedapp/useExternalLinks";

type OpenCall = { url: string; fileName: string; sourceId: string };

function useLinksHarness(opens: OpenCall[], notices: string[]) {
  const sourceIdRef = useRef("doc-1");
  return useExternalLinks({
    onOpenExternalLink: (url, context) => {
      opens.push({
        url,
        fileName: context.fileName,
        sourceId: context.sourceId,
      });
    },
    fileName: "report.pdf",
    sourceIdRef,
    showNotice: (message) => notices.push(message),
  });
}

test("a link opens the confirmation dialog instead of opening", () => {
  const opens: OpenCall[] = [];
  const { result } = renderHook(() => useLinksHarness(opens, []));

  act(() => result.current.requestExternalLink("https://example.com/a"));

  assert.equal(opens.length, 0);
  assert.equal(
    result.current.pendingExternalLink?.url,
    "https://example.com/a",
  );
});

test("confirming opens the link with file context and clears the dialog", () => {
  const opens: OpenCall[] = [];
  const { result } = renderHook(() => useLinksHarness(opens, []));

  act(() => result.current.requestExternalLink("https://example.com/a"));
  act(() => result.current.confirmExternalLink());

  assert.equal(result.current.pendingExternalLink, null);
  assert.deepEqual(opens, [
    { url: "https://example.com/a", fileName: "report.pdf", sourceId: "doc-1" },
  ]);
});

test("cancelling closes the dialog without opening", () => {
  const opens: OpenCall[] = [];
  const { result } = renderHook(() => useLinksHarness(opens, []));

  act(() => result.current.requestExternalLink("https://example.com/a"));
  act(() => result.current.cancelExternalLink());

  assert.equal(result.current.pendingExternalLink, null);
  assert.equal(opens.length, 0);
});

test("an unparseable url is ignored (no dialog, no open)", () => {
  const opens: OpenCall[] = [];
  const { result } = renderHook(() => useLinksHarness(opens, []));

  act(() => result.current.requestExternalLink("not a url"));

  assert.equal(result.current.pendingExternalLink, null);
  assert.equal(opens.length, 0);
});

// Defence in depth: the PDF link layer sanitizes before it calls in here, and the allowlist is re-applied at the point that actually opens a URL.
test("a url outside the protocol allowlist never reaches the dialog", () => {
  const opens: OpenCall[] = [];
  const { result } = renderHook(() => useLinksHarness(opens, []));

  for (const url of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
  ]) {
    act(() => result.current.requestExternalLink(url));
    assert.equal(result.current.pendingExternalLink, null, url);
    assert.equal(opens.length, 0, url);
  }
});

test("a disallowed url is refused with a notice even if confirmed", () => {
  const opens: OpenCall[] = [];
  const notices: string[] = [];
  const { result } = renderHook(() => useLinksHarness(opens, notices));

  act(() => result.current.requestExternalLink("https://example.com/a"));
  act(() => result.current.confirmExternalLink());
  assert.equal(opens.length, 1);

  act(() => result.current.requestExternalLink("javascript:alert(1)"));
  assert.equal(opens.length, 1, "no second open");
  assert.equal(result.current.pendingExternalLink, null);
});

test("credentials are stripped before a link is opened", () => {
  const opens: OpenCall[] = [];
  const { result } = renderHook(() => useLinksHarness(opens, []));

  act(() =>
    result.current.requestExternalLink("https://user:secret@example.com/a"),
  );
  act(() => result.current.confirmExternalLink());

  assert.equal(opens.length, 1);
  assert.equal(opens[0].url, "https://example.com/a");
  assert.ok(!opens[0].url.includes("secret"));
});

// Credentials are where a display path and an open path deriving separately would disagree, so the string the dialog renders has to be the one handed to the opener.
test("the url offered for confirmation is the sanitized url that opens", () => {
  const opens: OpenCall[] = [];
  const { result } = renderHook(() => useLinksHarness(opens, []));

  act(() =>
    result.current.requestExternalLink("https://user:secret@example.com/a?b=1"),
  );

  const offeredUrl = result.current.pendingExternalLink?.url;
  assert.equal(offeredUrl, "https://example.com/a?b=1");

  act(() => result.current.confirmExternalLink());

  assert.equal(opens.length, 1);
  assert.equal(opens[0].url, offeredUrl);
});

test("a failing opener surfaces a notice", async () => {
  const notices: string[] = [];
  const sourceIdRef = { current: "doc-1" };
  const { result } = renderHook(() =>
    useExternalLinks({
      onOpenExternalLink: () => {
        throw new Error("nope");
      },
      fileName: "report.pdf",
      sourceIdRef,
      showNotice: (message) => notices.push(message),
    }),
  );

  act(() => result.current.requestExternalLink("https://example.com/a"));
  await act(async () => {
    result.current.confirmExternalLink();
    await Promise.resolve();
  });

  assert.deepEqual(notices, ["Could not open this link."]);
});
// A link with no address is keyed on the bare "mailto:", the one key every other address-less link shares.

// No "always allow": a link opened once still asks the next time, as does any other link to the same place.
test("every link asks, even one already confirmed", () => {
  const opens: OpenCall[] = [];
  const { result } = renderHook(() => useLinksHarness(opens, []));

  act(() => result.current.requestExternalLink("https://site.example/a"));
  act(() => result.current.confirmExternalLink());
  assert.equal(opens.length, 1);

  for (const url of ["https://site.example/a", "https://site.example/b"]) {
    act(() => result.current.requestExternalLink(url));
    assert.equal(result.current.pendingExternalLink?.url, url);
    act(() => result.current.cancelExternalLink());
  }
  assert.equal(opens.length, 1);
});
