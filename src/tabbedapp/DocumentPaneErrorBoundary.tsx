import { Component, type ReactNode } from "react";

type DocumentPaneErrorBoundaryProps = {
  children: ReactNode;
  // The view went down without handing its session back, so everything since that tab was last parked is gone - the caller must stop treating the parked copy as current.
  onViewCrash: () => void;
};

type DocumentPaneErrorBoundaryState = { error: Error | null };

// A lazy chunk that 404s after a redeploy (or any other uncaught error in one document's own view - the core is large, and this is its only backstop) would otherwise take the whole shell down with it, every other open tab included: Suspense only catches a still-loading promise, not a thrown one. Scoped to a single pane, so the rest of the shell survives and the reader can at least close the one tab that broke. Its caller keys each pane's DocumentTabContent by documentId, so a different document swapped into the same pane position always remounts a fresh boundary rather than reusing one still holding a previous tab's error.
export class DocumentPaneErrorBoundary extends Component<
  DocumentPaneErrorBoundaryProps,
  DocumentPaneErrorBoundaryState
> {
  override state: DocumentPaneErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  override componentDidCatch() {
    this.props.onViewCrash();
  }

  override render() {
    if (this.state.error) {
      // Only a message, kept to this one tab: the rest of the app carries on, and the tab closes like any other, from its own close button.
      return (
        <div
          className="tabbedapp-document-pane tabbedapp-document-pane-error"
          role="alert"
        >
          <p>This document failed to load.</p>
        </div>
      );
    }
    return this.props.children;
  }
}
