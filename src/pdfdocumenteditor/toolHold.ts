import type { PdfAnnotation, Tool } from "./types";

// Which marks a press with this tool selects or moves rather than draws over. The highlight tool takes hold of highlights, text or freehand, as before; the draw tool never did, since strokes are too thin to press precisely while drawing beside them.
export function toolTakesHoldOf(tool: Tool, annotation: PdfAnnotation) {
  switch (tool) {
    case "select":
      return true;
    case "highlight":
      return (
        annotation.kind === "textHighlight" ||
        annotation.kind === "freehandHighlight"
      );
    case "draw":
      return false;
    case "textHighlight":
    case "freehandHighlight":
    case "freeText":
    case "stickyNote":
    case "imageStamp":
      return annotation.kind === tool;
    default:
      return false;
  }
}
