# Suite style

The PDF Annotator and the reference manager should look like parts of one suite, but they don't share code. Each app keeps its own `src/theme.css`. This note is what keeps them alike, and both apps keep the same copy of it. When you change a value in one app, make the same change in the other app's theme and in both copies of this note, or decide on purpose to let them differ and record it under "Where the apps differ".

## Colour

Every colour has a light and a dark value, written as `light-dark(light, dark)`, and both apps follow the system scheme.

| Role    | Light       | Dark        | Used for                                   |
| ------- | ----------- | ----------- | ------------------------------------------ |
| Canvas  | `#f5f3f0`   | `#161614`   | Page background behind panels              |
| Surface | `#ffffff`   | `#211f1d`   | Panels, cards, buttons, the tab strip      |
| Ink     | `#1c1917`   | `#e9e7e2`   | Text and icons                             |
| Accent  | same as ink | same as ink | Primary buttons, focus ring, active states |
| Success | `#1c7851`   | `#10a66e`   | Saved, done                                |
| Warning | `#8e6112`   | `#c88700`   | Needs attention                            |
| Danger  | `#b8413f`   | `#e17069`   | Destructive actions, errors                |

These values are derived from ink, not picked separately:

- **Muted text:** ink at 72%.
- **Borders:** ink at 12%.
- **Control borders:** ink at 50%, so that a control's edge passes WCAG's 3:1 contrast in both schemes.
- **Washes:** ink at 6% and 12%.

Under `prefers-contrast: more`, the same roles get stronger values. Colour is never the only signal for a status: always add an icon or a word.

The browser's own window colour (`theme-color`) matches whatever the app paints along the top of its window (see "Where the apps differ").

## Type

- **Font:** the system sans-serif (`ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`), for both body text and headings. No web fonts.
- **Sizes (rem):** 0.75 (xs), 0.8125 (sm), 0.875 (md), 0.9375 (lg, body text). Headings use 1.25, 1.5 and 2.
- **Weights:** 500 (medium), 600 (semibold), 700 (bold).

## Spacing and shape

- **Spacing steps (rem):** 0.125, 0.25, 0.5, 0.75, 1, 1.5.
- **Controls:** 1.5, 1.75, 2 and 2.5 rem tall. 1.5 rem (24 px) is the smallest pointer target allowed, per WCAG 2.2.
- **Icons:** from lucide, at 12, 14, 16 or 20 px: 12 to 16 beside text and in icon buttons, 20 for the largest controls (the home screen's actions, the annotation tools).
- **Corner radius:** 4, 6 and 8 px, and 999 px for pills. Buttons use 8 px, and icon buttons use 6 px. Use the `--theme-radius-*` tokens rather than the numbers.
- **Elevation:** one soft shadow for raised panels and one stronger shadow for anything that floats (menus, dialogs, notices). In dark mode, raised and floating surfaces are also slightly lighter than Surface.
- **Dialogs:** sit on a blurred canvas wash.
- **Focus:** a 2 px outline in the accent colour on `:focus-visible`.
- **Motion:** 120 ms with `ease`, through the `--theme-duration-fast` and `--theme-ease` tokens. Turned off under `prefers-reduced-motion`.

## Feel

- Quiet and neutral: warm greys with no brand colour. Ink is the accent.
- Plain sentence-case labels.
- Floating panels sit on the canvas rather than in a heavy frame.

## Where the apps differ

- **Window colour:** the annotator's top edge is its tab strip, so its `theme-color` is Surface. The reference manager's panes float on the canvas right up to the top edge, so its `theme-color` is Canvas.
- **Dialog widths:** the reference manager's dialogs for working on references are nearly full-window, up to 60 rem, and a short question is 34 rem. The annotator sizes each dialog to its content.
