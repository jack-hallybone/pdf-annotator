// An image's right-click menu: crop, and the two tools that make it smaller. Both of those change the image for good once saved, so each says what it does before it is chosen.
import { Crop, Image as ImageIcon, Scissors } from "lucide-react";
import { useEffect, useRef } from "react";
import { isCropped } from "../imageCrop";
import { REDUCE_TARGET_DPI, imageStampDpi } from "../imageReencode";
import type { ImageStampAnnotation } from "../types";

export function ImageContextMenu({
  annotation,
  cropping,
  onClose,
  onReduceResolution,
  onRemoveCroppedArea,
  onToggleCrop,
  position,
  visibleWidthMm,
}: {
  annotation: ImageStampAnnotation;
  cropping: boolean;
  onClose: () => void;
  onReduceResolution: (dpi: number) => void;
  onRemoveCroppedArea: () => void;
  onToggleCrop: () => void;
  // Within the page, in CSS pixels from its top-left corner.
  position: { x: number; y: number };
  visibleWidthMm: number;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const dpi = imageStampDpi(annotation, visibleWidthMm);

  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    // A press, a wheel turn (a scroll or a zoom) or a resize anywhere else closes it, so it is never left beside an image that has moved.
    const closeOnOutside = (event: Event) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    window.addEventListener("pointerdown", closeOnOutside, true);
    window.addEventListener("wheel", closeOnOutside, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", closeOnOutside, true);
      window.removeEventListener("wheel", closeOnOutside, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  function choose(action: () => void) {
    onClose();
    action();
  }

  return (
    <div
      aria-label="Image"
      className="panel floating menu image-context-menu z-dropdown"
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
      onPointerDown={(event) => event.stopPropagation()}
      ref={menuRef}
      role="menu"
      style={{ left: position.x, top: position.y }}
    >
      <button
        className="image-context-menu-item"
        onClick={() => choose(onToggleCrop)}
        role="menuitem"
        type="button"
      >
        <Crop className="image-context-menu-icon" size={14} />
        <span>{cropping ? "Finish cropping" : "Crop"}</span>
      </button>
      <div className="menu-separator" role="separator" />
      <button
        className="image-context-menu-item"
        disabled={!isCropped(annotation.crop)}
        onClick={() => choose(onRemoveCroppedArea)}
        role="menuitem"
        title="Cut the hidden part out of the file, so it is smaller. The crop can no longer be widened afterwards."
        type="button"
      >
        <Scissors className="image-context-menu-icon" size={14} />
        <span>Remove cropped area</span>
      </button>
      <div className="image-context-menu-note" role="presentation">
        Reduce image quality (now {Math.round(dpi)} dpi at this size)
      </div>
      {REDUCE_TARGET_DPI.map((target) => (
        <button
          className="image-context-menu-item"
          disabled={!(dpi > target)}
          key={target}
          onClick={() => choose(() => onReduceResolution(target))}
          role="menuitem"
          title={`Resample the image to ${target} pixels per inch at the size it is placed, so the file is smaller.`}
          type="button"
        >
          <ImageIcon className="image-context-menu-icon" size={14} />
          <span>
            {target} dpi
            {target === 300
              ? " (print)"
              : target === 150
                ? " (draft print)"
                : " (screen)"}
          </span>
        </button>
      ))}
    </div>
  );
}
