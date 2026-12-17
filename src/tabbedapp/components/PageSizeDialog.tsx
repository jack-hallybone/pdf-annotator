// Asks for the size of a new blank page or document: a named size in either orientation, or any width and height in millimetres.
import { useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  MAX_PAGE_SIDE_MM,
  MIN_PAGE_SIDE_MM,
  PAGE_SIZE_PRESETS,
  isValidPageSideMm,
  matchingPageSizePreset,
  type PageSizeMm,
} from "../../pageSizes";
import { useFocusTrap } from "../useFocusTrap";

const CUSTOM = "custom";

function roundMm(value: number) {
  return Math.round(value * 10) / 10;
}

export function PageSizeDialog({
  backdropClassName = "z-dialog-backdrop",
  confirmLabel,
  initialSize,
  onCancel,
  onConfirm,
  title,
}: {
  // Where the backdrop stacks: over one document by default, over the whole app from the shell.
  backdropClassName?: string;
  confirmLabel: string;
  initialSize: PageSizeMm;
  onCancel: () => void;
  onConfirm: (size: PageSizeMm) => void;
  title: string;
}) {
  const titleId = useId();
  const presetId = useId();
  const orientationId = useId();
  const widthId = useId();
  const heightId = useId();
  const dialogRef = useRef<HTMLElement | null>(null);
  useFocusTrap(dialogRef, true);

  const [width, setWidth] = useState(String(roundMm(initialSize.widthMm)));
  const [height, setHeight] = useState(String(roundMm(initialSize.heightMm)));
  const widthMm = Number(width);
  const heightMm = Number(height);
  const valid = isValidPageSideMm(widthMm) && isValidPageSideMm(heightMm);
  const preset = valid ? matchingPageSizePreset({ widthMm, heightMm }) : null;
  const landscape = valid && widthMm > heightMm;

  function choosePreset(id: string) {
    const next = PAGE_SIZE_PRESETS.find((candidate) => candidate.id === id);
    if (!next) {
      return;
    }
    const [w, h] = landscape
      ? [next.heightMm, next.widthMm]
      : [next.widthMm, next.heightMm];
    setWidth(String(roundMm(w)));
    setHeight(String(roundMm(h)));
  }

  function chooseOrientation(value: string) {
    if ((value === "landscape") !== landscape && valid) {
      setWidth(height);
      setHeight(width);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (valid) {
      onConfirm({ widthMm, heightMm });
    }
  }

  return (
    <div
      className={`backdrop ${backdropClassName} page-size-backdrop no-print`}
      onPointerDown={onCancel}
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="panel floating dialog page-size-dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          }
        }}
        onPointerDown={(event) => event.stopPropagation()}
        ref={dialogRef}
        role="dialog"
      >
        <h2 className="dialog-title" id={titleId}>
          {title}
        </h2>
        <form className="page-size-form" onSubmit={submit}>
          <div className="field page-size-field-wide">
            <label className="field-label" htmlFor={presetId}>
              Size
            </label>
            <select
              autoFocus
              id={presetId}
              onChange={(event) => choosePreset(event.target.value)}
              value={preset?.id ?? CUSTOM}
            >
              {PAGE_SIZE_PRESETS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
              <option value={CUSTOM}>Custom</option>
            </select>
          </div>
          <div className="field page-size-field-wide">
            <label className="field-label" htmlFor={orientationId}>
              Orientation
            </label>
            <select
              disabled={!valid || widthMm === heightMm}
              id={orientationId}
              onChange={(event) => chooseOrientation(event.target.value)}
              value={landscape ? "landscape" : "portrait"}
            >
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor={widthId}>
              Width (mm)
            </label>
            <input
              aria-invalid={isValidPageSideMm(widthMm) ? undefined : "true"}
              id={widthId}
              inputMode="decimal"
              max={MAX_PAGE_SIDE_MM}
              min={MIN_PAGE_SIDE_MM}
              onChange={(event) => setWidth(event.target.value)}
              step="any"
              type="number"
              value={width}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor={heightId}>
              Height (mm)
            </label>
            <input
              aria-invalid={isValidPageSideMm(heightMm) ? undefined : "true"}
              id={heightId}
              inputMode="decimal"
              max={MAX_PAGE_SIDE_MM}
              min={MIN_PAGE_SIDE_MM}
              onChange={(event) => setHeight(event.target.value)}
              step="any"
              type="number"
              value={height}
            />
          </div>
          {valid ? null : (
            <p className="dialog-body page-size-field-wide" role="status">
              Each side must be between {MIN_PAGE_SIDE_MM} and{" "}
              {MAX_PAGE_SIDE_MM} mm.
            </p>
          )}
          <div className="dialog-actions page-size-field-wide">
            <button onClick={onCancel} type="button">
              Cancel
            </button>
            <button className="primary" disabled={!valid} type="submit">
              {confirmLabel}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
