// The page sizes offered for a new blank page or document, in millimetres and portrait. Kept free of pdf-lib, so the shell can read them without pulling it in.

export type PageSizePreset = {
  id: string;
  label: string;
  // Portrait: width never more than height.
  widthMm: number;
  heightMm: number;
};

export const PAGE_SIZE_PRESETS: readonly PageSizePreset[] = [
  { id: "a3", label: "A3", widthMm: 297, heightMm: 420 },
  { id: "a4", label: "A4", widthMm: 210, heightMm: 297 },
  { id: "a5", label: "A5", widthMm: 148, heightMm: 210 },
  { id: "a6", label: "A6", widthMm: 105, heightMm: 148 },
  { id: "letter", label: "Letter", widthMm: 215.9, heightMm: 279.4 },
  { id: "legal", label: "Legal", widthMm: 215.9, heightMm: 355.6 },
  { id: "photo-4x6", label: "Photo 6 × 4 in", widthMm: 101.6, heightMm: 152.4 },
  { id: "photo-5x7", label: "Photo 7 × 5 in", widthMm: 127, heightMm: 177.8 },
  { id: "photo-8x10", label: "Photo 10 × 8 in", widthMm: 203.2, heightMm: 254 },
];

// PDF allows 3 to 14,400 units a side; these bounds sit well inside that and outside anything printable.
export const MIN_PAGE_SIDE_MM = 10;
export const MAX_PAGE_SIDE_MM = 2000;

const POINTS_PER_MM = 72 / 25.4;

export type PageSizeMm = { widthMm: number; heightMm: number };

export function pageSizeToPoints({
  widthMm,
  heightMm,
}: PageSizeMm): [number, number] {
  return [widthMm * POINTS_PER_MM, heightMm * POINTS_PER_MM];
}

export function pointsToPageSizeMm(width: number, height: number): PageSizeMm {
  return { widthMm: width / POINTS_PER_MM, heightMm: height / POINTS_PER_MM };
}

export function isValidPageSideMm(value: number) {
  return (
    Number.isFinite(value) &&
    value >= MIN_PAGE_SIDE_MM &&
    value <= MAX_PAGE_SIDE_MM
  );
}

// The preset a size is, in either orientation, to a tenth of a millimetre.
export function matchingPageSizePreset({ widthMm, heightMm }: PageSizeMm) {
  const short = Math.min(widthMm, heightMm);
  const long = Math.max(widthMm, heightMm);
  return (
    PAGE_SIZE_PRESETS.find(
      (preset) =>
        Math.abs(preset.widthMm - short) < 0.1 &&
        Math.abs(preset.heightMm - long) < 0.1,
    ) ?? null
  );
}
