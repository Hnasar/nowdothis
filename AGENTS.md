# Agent instructions for nowdothis

## Tests

- Run `npm test` after changes (Worker `node:test` + Playwright web suite).
- CI runs `npm test` before deploying GitHub Pages and the Cloudflare Worker.

## UI invariants

This is a static HTML/CSS/JS app with no build step. Avoid one-off per-ID layout overrides that let symmetric spacing and shared component sizing drift.

- **Use shared tokens and classes.** `--action-main-height` is the primary scale anchor: side-button height, action font size, icon-button size, corner button size, `--edit-gap`, header/meta minimum heights, and editor height budget derive from it. Do not reintroduce separate mobile overrides for derived values; override the main token once if the whole UI should scale. Action buttons must use `.action-main` or `.action-side`; top/bottom editor labels use `.eyebrow` and `--edit-gap`. Do not add per-ID `height`, `margin`, `padding`, `font-size`, or `line-height` rules for standard action controls or eyebrow text.
- **Keep invariants encoded.** Examples currently enforced: top and bottom eyebrow text are equidistant from the editor (`--edit-gap` + flex alignment); all main/side buttons share the same rendered height across list/focus/wait/finished screens; and the list `start` row and focus `done` row share the same vertical center (shared `--stage-height` / `--focus-gap` scaffold + `--action-row-offset`, with the editor height solved from those tokens).
- **Test geometry, not just appearance.** When changing spacing, typography, or button sizing, update/extend `tests/web/ui-invariants.spec.js` with bounding-box assertions for both desktop and mobile viewports rather than relying only on screenshots or visual inspection.
- **Avoid JS/CSS duplication.** If JS needs layout geometry, derive from CSS variables or measure the DOM; do not hardcode duplicate pixel sizes in both places.
- **Keep scrolling native/GPU-friendly.** Do not add non-passive `touchmove`/`pointermove` handlers or read layout (`getComputedStyle`, `scrollHeight`, `scrollTop`) during scroll events. Lock the page with CSS (`position: fixed`, `overflow: hidden`, `overscroll-behavior: none`) and let `.editor`/modals scroll natively.
- **Keep history swipes off the layout path.** Gesture startup must not force synchronous layout (`scrollTop` writes on clones, per-line `Range.getClientRects`, interleaved DOM writes/reads). Batch measurements before mutations, use CSS/GPU transforms + shared `--swipe-duration`/`--swipe-ease`, and keep pointer handlers passive.
- Prefer flex/grid `gap` and shared component classes over adding compensating margins or per-element overrides.
