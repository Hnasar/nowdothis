# History feature spec

## Summary

A local-only history of past list runs, browsed directly in the editor with a swipe carousel and an Instagram/iOS-style dot visualizer under the edit box. Every run keeps its list text, completion marks, planned/actual durations, and completion times. History never leaves the device.

The live list is the rightmost “current page”; older runs sit to its left.

## Goals

- Let the user navigate past list runs without leaving the edit screen or opening a separate modal.
- Preserve each past run's formatting, completed tasks, planned/actual timing, and whether it was finished or partial.
- Keep the live list editing/start flow unchanged.
- Match the existing monochrome UI, mobile behavior, and local-first privacy.

## Non-goals / later

- Cross-device sync or accounts.
- Editing past history runs in place.
- Editing a past run in place (duplicate creates a fresh pending live list).
- Analytics, streaks, charts, notifications, import/export.

## Navigation placement & controls

On the edit screen, the header row keeps the label and the dot visualizer sits centered in the gap under the editor:

```
Now do this
┌──────────────────────────────────────────────┐
│ 2pm                                          │
│ Merge pherrit                          ...   │
└──────────────────────────────────────────────┘
                 ●  ━━  ○  ○
```

- Existing `NOW DO THIS` label stays top-left; there are no arrow buttons.
- Dot visualizer: one page per list run plus the live list; active page is a bright light dot, inactive pages are small dim dots. Always visible, including a single live dot before any history exists.
- Up to 7 dots are shown in a sliding window centered around the active page for deep history.
- The active pill follows swipe progress continuously between pages and animates to its settled page on commit/cancel.
- Press and hold on the dot visualizer, then drag horizontally to scrub continuously across many runs at once (drag right toward newer/live pages, left toward older pages); full-card CSS slides transition between runs and release snaps to the nearest page.
- Accessible label announces the current page (e.g. `Past list, 2 of 5` / `Current list, 5 of 5`).
- The summary/action row under the editor stays fixed while editor cards, labels, and dots animate. Only changing parts crossfade (summary text and buttons whose visibility changes); controls shared by both pages such as `?`, `duplicate`, and `delete` stay fully opaque without flashing, and buttons never scroll.
- When the live list has entered text, a small subtle `+` appears immediately to the right of the dots as an affordance for the swipe-left new-list gesture; it hides during gestures, in history views, and when the live editor is empty.
- Swipe left/right on the edit screen to move through history like a native carousel:
  - Swipe right → previous/older run; swipe left → newer/next run/live.
  - Neighbor view follows the finger, snaps to the next view past ~25% width or on a fling, and otherwise springs back; edge swipes rubber-band and snap back.
  - At the live list, swiping left pulls against increasing friction to reveal a new-list button; crossing the threshold primes it, backing off unprimes it, and holding it primed until the button white fill completes (160ms) arms it, starting the ripple animation at that same moment. Quick flicks snap back; releasing after the hold animates to a fresh empty list while archiving the previous list (empty live list is a no-op).
  - Vertical scrolling/text editing gestures are not hijacked (horizontal intent only, interactive controls excluded; the dot scrub handle uses its own `touch-action: none` hit area).
- Optional keyboard shortcut on the list screen: `Alt+←` / `Alt+→` when not typing in a text field.
- Remove the tray **history** action and the standalone history modal from the earlier draft. History lives in the editor itself.

## View states

### Live view (position 0)

- Exactly the current edit screen: editable textarea, summary line, `clear` (when all done), `start`, `?`.
- Editing/typing behaves as today. Starting the list leaves history untouched; the current run is only snapshotted when the run ends.

### Past run view (position ≥ 1)

- Swiping right reveals that past run's snapshot; swiping left walks back to newer runs and finally the live view.
- The live draft is never lost or overwritten while browsing history. Returning to live restores the current textarea/state exactly.
- The editor is **read-only** in history view:
  - Textarea is `readonly`, cannot be edited; focus/caret not required.
  - Same shadow rendering, wrapping, indentation, wrap marks, and time/duration column styling as the live editor.
  - Completed tasks remain dimmed/struck as in the live editor; pending tasks in a partial run remain normal text.
- Header label changes from `NOW DO THIS` to a compact context label, e.g.:
  - `PAST LIST · Today, 2:14 PM`
  - `PAST LIST · Yesterday, 9:30 AM`
  - `PAST LIST · Wed, Dec 17, 2:14 PM`
  - Kept uppercase/muted like the existing label, truncating gracefully on narrow screens.
- Bottom row:
  - Summary line shows that run's stats instead of live totals, in compact planned/actual form without task counts or seconds:
    - Two lines: `planned 1h20m` then `actual 1h12m`
  - Time intervals are frozen to when the run was archived (new runs store a schedule snapshot; older runs fall back to `endedAt`) and are never recalculated from the current clock. No live now separator is shown in past views.
  - `start` is replaced by controls in order **delete**, **duplicate**, **help**. Delete removes the run and shows a temporary **undo** button to the left of delete for ~4s, rising up subtly when it appears; duplicate uses a copy-plus icon to start a fresh pending live list from the past run while archiving the current edited live list first (even if it has no completed tasks). Deleting drops the current page down with CSS, then slides the replacement page in from the appropriate side while the fixed meta row crossfades.
  - `clear` hidden; `?` help button remains. Back to live is via swiping left (forward) or `Esc`.
  - The status bar / timer stays hidden as it is on the list screen.
- `Esc` in past-run view:
  1. closes any open tray/popover/details first (existing behavior),
  2. then returns to live view (does **not** start focus).
  - `Esc` on live list continues to toggle to focus as today.

## Data capture rules

- History records **list runs**. A run starts when the user starts a list from the edit screen (or restarts a finished list) and ends when:
  - all tasks are finished and the user leaves the finished screen (`restart`, `edit` → new run/clear, `new list`), or
  - the user clears the list (`edit` → `clear`), or
  - the current list is replaced (import/share/new list).
- A run with **zero completed tasks** is discarded (not shown in history), except that an explicit swipe-left new-list pull archives the current non-empty draft as a partial run.
- A run with at least one completed task is saved as a snapshot:
  - Finished runs are marked completed.
  - Partially completed runs are kept and marked partial.
- **Important:** the live, actively running list is never in history yet. Only ended runs appear as dots to the left of the live page.
- Completing a task does not create a separate history entry mid-run; undo/redo within a run affects only the live state.
- Restarting a finished list archives the finished run, then starts a fresh live run with the same tasks.
- Editing a past run is not allowed; editing the live list only affects the live run.
- Import/share never imports history entries; imported lists start as live lists.
- History storage failures are silent and must never block task completion or navigation.
- Undo after finishing (finished-screen **undo**) removes the archived snapshot for that run if it was just created, keeping live state and history consistent.
- Multiple tabs: snapshot writes read-modify-write `localStorage`; an open history view refreshes/normalizes when storage changes.

## Data model

Key: `nowdothis.history.v1` in `localStorage` (text-only, small).

```json
{
  "version": 1,
  "runs": [
    {
      "id": "uuid",
      "startedAt": 1765929600000,
      "endedAt": 1765933200000,
      "completed": true,
      "draft": "2pm\nMerge pherrit - 15\n[x] breakfast - 15",
      "totalTasks": 5,
      "completedTasks": 5,
      "expectedMinutes": 80,
      "actualSeconds": 4032,
      "tasks": [
        {
          "text": "read a book",
          "minutes": 30,
          "done": true,
          "actualSeconds": 1742,
          "completedAt": 1765930800000
        }
      ]
    }
  ]
}
```

- `draft` is the editor text at run end with completion markers applied — used to render the past run with preserved formatting/newlines.
- `tasks` carries timing/state metadata parallel to the tasks parsed from `draft` (needed for stats and durations).
- `startedAt` is captured at first start; `endedAt` is snapshot creation time.
- `expectedMinutes` sums planned durations; `actualSeconds` sums actual completed durations.
- Retention: cap at **100 runs / 500 completed tasks** (whichever comes first) and 365 days; prune oldest on write. Target < 150 KB.
- Schema validation on load: drop malformed runs/fields, ignore unknown versions; existing installs start empty (no backfill).
- Storage ordering: chronological oldest → newest; live view is the rightmost page after the newest run. Swiping right moves to older runs; swiping left moves forward toward live.

## Clear history

- Moved to **Settings** as a subtle row: `history  [clear]` with `confirm('Clear all history?')`.
- Disabled/hidden when history is empty.
- Clearing history removes `nowdothis.history.v1` and any open past-run view returns to live view. It never affects the current list, settings, feedback drafts, or alarms.

## Privacy

- Local-only. Never sent to Worker/GitHub feedback/push payloads. Share links export only the list currently being viewed (the live list or the selected past run), never other history entries or run metadata.
- Past-run drafts live only in `localStorage`; clearing site data clears history.

## Accessibility & responsive behavior

- Dot visualizer is a visual `role="img"` indicator with an `aria-label` describing the current page; it does not steal focus or intercept touches.
- Dots sit in the existing gap between editor and summary row without shifting editor/action layout.
- Context label uses `aria-live="polite"` so screen readers announce entering/leaving history.
- Past view `readonly` textarea is non-focusable (`tabindex="-1"`, `inputmode="none"`, pointer focus prevented) so tapping a past list on mobile cannot open a keyboard, focus-scroll, or shift the viewport.
- Mobile: dots stay centered under the editor with no horizontal overflow at 320px.
- Reduced-motion users see instant view changes (no slide/dot animation); optional subtle fade allowed otherwise.

## Test plan

Add Playwright e2e tests:

1. Complete a list → restart → list started again: dots are visible, swiping right opens the past run, swiping left returns live, and bounds snap back cleanly.
2. Browsing history preserves live draft edits; returning to live restores textarea contents, summary, and `start`.
3. Past view shows context label, stats (planned/actual or partial `x of y`), readonly editor, hides clear/start, and `current`/Esc returns live.
4. `Esc` in past view returns live without entering focus; `Esc` on live still enters focus.
5. Partial run: complete one task, clear list → history shows partial run with pending task unmarked and correct stats.
6. Undo from finished screen rolls back the archived run; zero-completion runs never appear.
7. Reload persistence: history survives reload; malformed `localStorage` history falls back safely.
8. Settings clear history: confirm empties history, hides past view, and leaves the live list intact (the single live dot remains).
9. Privacy: share links from live view export the live list, share links from a past view export only that selected past list, and feedback submission payloads never contain history drafts.
10. Mobile viewport: dots stay centered under the editor, past view doesn't horizontally scroll, text/time labels stay in bounds, wrap arrows still work.

## Open questions

1. **Duplicate past list**: implemented in past view; removes completed markers and `took` actual-time suffixes, archives any current live/edited list first (even a pending/partial one), and starts the duplicate as a fresh pending live list without confirmation.
2. Partial runs appear in history dots with the same compact planned/actual summary.
3. Should undo from finished screen always remove the last archived run, or only within a short undo window? (Recommended: finished-screen `undo` removes the just-archived snapshot until the user leaves/mutates it.)
