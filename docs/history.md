# History feature spec

## Summary

A local-only history of completed work: every task marked done is recorded with its planned and actual duration, completion time, and which list run it belonged to. History is viewable in a minimal modal and never leaves the device.

It should answer “what did I finish recently, and how long did it actually take?” without adding any friction to the focus screen.

## Goals

- Capture completed tasks automatically when **done** is pressed.
- Group completed tasks into list runs (a start → finish/clear/restart cycle).
- Show history by day, newest first, with task text, completed time, actual duration, and list totals.
- Keep the current flow unchanged: no extra confirmations, no network calls, no effect on focus screen layout.
- Match the existing monochrome modal style (feedback/settings) and work offline.
- Remain local-first/private: history is never sent to the Worker, GitHub feedback, push payloads, or share links.

## Non-goals / later

- Cross-device sync or accounts.
- Editing history entries.
- Analytics, streaks, charts, or notifications.
- Importing/exporting history.
- Reusing/restarting a past list (Phase 2 candidate; see Open questions).

## Entry points

- Add a **history** action to the `...` tray menu, immediately before **settings**:
  `feedback · dark/light · share · history · settings`
- The history modal opens as a centered scrollable panel on desktop and a near-full-height sheet on mobile, matching the existing feedback/settings panels.
- Close with the `×` button, backdrop click, or `Esc` (Esc priority remains: lightbox → feedback → share → settings/history → details → tray → edit/focus).
- History remains accessible from the list, focus, wait, and finished screens.

## UI

### Header

- Title: **History**
- Summary line: `N tasks · X hr Y min` for the currently shown history (all time), using existing `formatHrMin`.
- Right side: small text button **clear** (destructive, requires confirm) and close `×`.
- If history is empty: calm empty state `nothing finished yet` and no clear button.

### Timeline

- Sections grouped by local calendar day, newest first:
  - `Today`, `Yesterday`, then localized date like `Wed, Dec 17` for older days.
- Inside each day, list runs are separated by a subtle rule / spacing.
- Each list run header:
  - completion or last-activity time (e.g. `2:14 PM`)
  - summary: `5 tasks · 1 hr 12 min` (planned `expected 1 hr 20 min` if different)
  - partial runs show `3 of 5 tasks` instead of a completed check.
- Each task row:
  - task text (dimmed if completed; normal text; wraps cleanly)
  - actual duration (`4 min`, `45 sec`, using existing duration formatting)
  - completed time if useful (`2:03 PM`)—keep rows compact; on mobile show duration right-aligned like editor time labels.
  - reset badge only if `resets > 0` (`1 reset` style, muted).
- Long history scrolls inside the modal; panel max-height `min(80dvh, 42rem)`.

### Clear history

- **clear** button opens `confirm('Clear all history?')`.
- On confirm, remove the history store and re-render empty state.
- Clearing history must never affect the current task list, settings, theme, feedback drafts, or push alarms.

## Data capture rules

- A history entry is created only when a task transitions to done (`completeCurrentTask`), not when loaded/serialized from text.
- Undo (`undoTask` / undo toast / finished undo) removes the corresponding history entry for that task.
- Restarting a finished list closes the current list run and starts a new run; previously recorded history stays.
- Clearing/new-listing a partially completed list preserves completed tasks from that run; that run is marked partial.
- Editing completed lines in the editor or restoring a draft does not rewrite history.
- Importing a shared list or a new list never imports history entries.
- Unfinished lists with no completed tasks do not create history entries.
- If storage quota/parse fails, task completion must still succeed; history failures are silent and never block the app.

## Data model

Key: `nowdothis.history.v1` in `localStorage` (text-only; small enough that localStorage is fine).

```json
{
  "version": 1,
  "lists": [
    {
      "id": "uuid",
      "startedAt": 1765929600000,
      "endedAt": 1765933200000,
      "completed": true,
      "totalTasks": 5,
      "expectedMinutes": 80,
      "actualSeconds": 4032,
      "tasks": [
        {
          "id": "uuid",
          "text": "read a book",
          "minutes": 30,
          "actualSeconds": 1742,
          "completedAt": 1765930800000,
          "resets": 0
        }
      ]
    }
  ]
}
```

- `startedAt` comes from the list run's first start (new list or first task start).
- `endedAt` is set on finished screen, clear, restart, or starting a new list; partial runs keep `completed: false`.
- A task entry stores its own `id`; task objects keep the matching `historyId` so undo can remove the exact entry.
- `expectedMinutes` uses each task's minutes or the default at start; `actualSeconds` sums task `actualSeconds`.
- Retention: cap at **500 tasks / 100 list runs** (whichever hits first); prune oldest runs on write. Also prune runs older than 365 days. Target < 150 KB.
- On load: validate shape, drop malformed entries, ignore unknown versions. Existing installs without history start empty (no backfill of already-finished tasks).
- Read-modify-write on each completion so multiple tabs do not clobber each other; listen to `storage` events to refresh an open history modal.
- Keep history writes small and synchronous; avoid touching IndexedDB.

## Privacy

- Local-only. No Worker endpoint, no GitHub issue content, no share payload, and no push notification data includes history.
- History is not included in feedback screenshots automatically (existing capture only captures explicit user action).
- Clearing browser site data clears history, consistent with the rest of the app.
- Document in help/settings? Help privacy line already says data is local; no extra verbosity needed.

## Accessibility & responsive behavior

- Modal uses `role="dialog" aria-modal="true" aria-labelledby="history-heading"`.
- Focus moves to close button on open and returns to tray toggle on close, matching settings/feedback.
- Task text and time metadata remain readable at 200% zoom; no horizontal scrolling on 320px width.
- Reduced-motion users get no opening animation (existing modal patterns).
- History list is ordinary DOM text, selectable? (Existing app disables user-select globally; allow selection in modal if useful, or keep non-selectable for consistency.)

## Test plan

Worker tests unchanged. Add Playwright e2e tests:

1. Complete two tasks → open history from tray → shows Today section with both tasks, durations, and list summary.
2. Undo a completed task → its history entry disappears; restarting and completing again adds a new run.
3. Finished list edit → clear clears current list but leaves history; history clear empties history without touching current list.
4. Partial list: complete one of two tasks, clear list → history shows partial run `1 of 2 tasks`.
5. Reload persistence: history survives reload; malformed `localStorage` history falls back to empty without breaking boot.
6. Privacy: share link generation and feedback submission payloads do not contain history text.
7. Tray order and Esc behavior updated for the new history button/modal.
8. Unit-level checks for retention pruning and schema validation if helpers are extracted (optional Node test script).

## Open questions

1. **Reuse a past list**: should each history run have a `reuse` action that loads its tasks back into the editor as a fresh pending list? (Recommended Phase 2.)
2. Should partial runs be included at all, or only fully completed lists? (Recommended: include completed tasks from partial runs, labeled clearly.)
3. Should **clear** in history clear everything or offer `clear all` only? (Recommended: clear all with confirm for MVP; no per-entry delete.)
