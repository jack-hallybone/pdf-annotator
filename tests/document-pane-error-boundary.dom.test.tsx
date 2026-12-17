import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "@testing-library/react";
import { DocumentPaneErrorBoundary } from "../src/tabbedapp/DocumentPaneErrorBoundary";

function Thrower(): never {
  throw new Error("boom");
}

// React still logs a caught error to the console by design (getDerivedState FromError does not suppress that) - expected noise from these two tests, not a sign either one is wrong.

test("a render error in the document pane is caught, not left to take the whole shell down with it", () => {
  const { container } = render(
    <DocumentPaneErrorBoundary onViewCrash={() => {}}>
      <Thrower />
    </DocumentPaneErrorBoundary>,
  );

  assert.ok(
    container.querySelector(".tabbedapp-document-pane-error"),
    "the boundary's fallback pane did not render",
  );
  assert.match(container.textContent ?? "", /failed to load/);
});

test("the fallback is only a message, with no controls of its own: the tab closes from its own close button", () => {
  const { container } = render(
    <DocumentPaneErrorBoundary onViewCrash={() => {}}>
      <Thrower />
    </DocumentPaneErrorBoundary>,
  );

  assert.equal(container.querySelectorAll("button").length, 0);
  assert.equal(container.textContent, "This document failed to load.");
});

test("a child that does not throw renders normally, with no fallback in sight", () => {
  const { container, getByText } = render(
    <DocumentPaneErrorBoundary onViewCrash={() => {}}>
      <p>All is well.</p>
    </DocumentPaneErrorBoundary>,
  );

  assert.ok(getByText("All is well."));
  assert.equal(container.querySelector(".tabbedapp-document-pane-error"), null);
});

// The shell has only the tab's parked copy left once the view is gone, and needs telling it is out of date.
test("a crash is reported to the caller, once", () => {
  let crashes = 0;
  render(
    <DocumentPaneErrorBoundary onViewCrash={() => (crashes += 1)}>
      <Thrower />
    </DocumentPaneErrorBoundary>,
  );

  assert.equal(crashes, 1);
});
