# Timing model & invariants

This document defines the timing model for the focus timer, schedule projection, and speedrun-style pace bank.

## Terminology

- **Planned duration** — task duration from `- 20m`, `- 1s`, `(5)`, or the default task time.
- **Anchor** — a wall-clock start time written by the user (`2pm: task` or a bare `2pm` line). Anchors are immutable; timing logic never inserts or rewrites time lines in the draft.
- **Active clock** — wall-clock time since the current task started. Once started, it keeps running through editing and backgrounding until completion. Only waiting *before* a task starts (the wait screen) is excluded.
- **Remaining** — `max(0, planned − active)`; never negative.
- **Overtime** — `max(0, active − planned)`; display-only, never stored. Always shown in red, independent of the bank color (overtime is red even while the overall bank is ahead/green).
- **Actual** — frozen active time when a task completes.
- **Planned timeline** — fixed baseline computed from task anchors and planned durations, using the run start time for untimed chains.
- **Planned finish** — a task's finish time on the planned timeline.
- **Now-cursor** — the earliest wall-clock time pending work can occupy when projecting. It starts at `now` for each evaluation and advances as projected tasks consume time. Derived, never stored.
- **Bank / split** — schedule delta: `actualOrProjectedFinish − plannedFinish`.
  - **Negative = ahead/faster = green**
  - **Positive = behind/late = red**
  - **Zero = on pace = neutral**
- **Split flash** — the bank value frozen at task completion; shown briefly only when a task is completed.
- **Conflict / missed anchor** — a task whose resolved projected start is at least a minute later than its planned anchor; shown red.

## Invariants

1. **Stored data is minimal.** Tasks persist planned duration, optional anchor, done state, and completion results (`actualSeconds`, `completedAt`). Remaining, overtime, splits, bank, projected intervals, and conflicts are derived. Completion timestamps survive editing/re-parsing; the run snapshots the default task duration so changing settings mid-run cannot rewrite active, finished, or archived timing.
2. **No timer reset.** There is no reset button, reset count, or pre-reset accumulated time.
3. **Active clock = wall time.** Once a task starts, active time advances through edits and backgrounding. The timer is attached to task identity (not its line index): editing preserves the timer while the task remains, and replacing/deleting it or clearing the list starts fresh.
4. **Pre-start wait is free.** Wait-screen time before a timed task starts does not count as active time. When a wait expires, the active clock starts at the planned anchor, even if the callback was delayed. Editing during a wait preserves the anchor, wait progress, and wait-alarm choice.
5. **Timer identities.**
   ```text
   remaining = max(0, planned − active)
   overtime  = max(0, active − planned)
   ```
   Remaining holds at `00:00`; overtime increments from `+00:00`. Overtime is always red and is never persisted.
6. **Manual completion is neutral.** A task marked done without timer data is treated as `actual = planned` for pace, finished stats, and history.
7. **Bank is schedule-based.** Bank is measured against planned finish times, not merely task duration deltas.
8. **Now-cursor projection.** Start at `now`; walk tasks top-to-bottom:
   - Done tasks are skipped in future projection.
   - The current running task occupies `now-cursor → now-cursor + max(0, planned − active)`.
   - A pending task starts at `max(now-cursor, anchor)` when anchored, otherwise at `now-cursor`.
   - `now-cursor` advances to that task's end.
9. **Anchors and drafts are immutable.** Entering or using edit never inserts, updates, or accumulates current-time lines in the textarea value/draft. User-written inline anchors and bare time lines are preserved exactly; an inline anchor takes precedence over an earlier bare time line, and a bare time line applies only to the next task (even when that task is already done).
10. **Visual now marker is chrome.** When completed tasks precede a pending task, the "now" separator sits at the boundary before the first pending task as non-editable overlay UI, without consuming textarea layout height or affecting caret alignment/selection. It is hidden when there is no such boundary.
11. **Bank recovery rule.**
    - While running: `bank = max(now, startedAt + planned) − plannedFinish(current)` (positive late, negative ahead).
    - During a planned gap/wait screen: bank holds the last completed checkpoint value.
    - When the next task starts after a planned gap: bank is recomputed from that actual start; starting on time recovers prior lateness, starting late carries it.
    - Back-to-back tasks carry bank unchanged.
    - At completion: `bank = completedAt − plannedFinish(task)` (or `actual − planned` fallback when no wall-clock completion exists).
12. **Split flash only at completion.** Completing a non-final task flashes its completion bank value once (negative green / positive red / zero neutral). No split flash appears while running or on the wait screen. The final task's result is shown on the finished screen.
13. **Bank badge visibility.** The top bank badge is hidden until at least one task is completed.
14. **Sign and colors.**
    - Negative bank/split: green (`--pace-ahead`).
    - Positive bank/split: red (`--pace-behind`).
    - Zero: muted/neutral.
    - Overtime counter: always red.
    - As overtime ticks up, the bank moves toward positive (behind/red): pace gets worse while the sign convention stays fixed.
15. **Finished result.** Finished screen shows final checkpoint bank with ahead/behind/on-pace wording and matching color.
16. **Schedule conflicts are red.** A timed task whose resolved start is at least one minute later than its anchor (overdue or pushed by an earlier task) shows its right-side interval label in red. Starts within the anchor's minute do not conflict.
17. **Persistence & undo.** Reload recomputes bank/remaining from stored plan and completion data. Alarm preferences round-trip reload. Undo targets the task just completed in the current run, never a pre-checked task; bank recomputes. Restart clears done data and hides bank.
18. **Readonly history isolation.** Past lists render with their archived default duration and without live active-task projection or a live now separator. Completing a task into a wait screen does not leak its split flash into the next task.

## Key acceptance criteria

1. Countdown displays remaining as `MM:SS` and fills progress bar by elapsed/planned.
2. At zero remaining, label holds `00:00 / goal`; red overtime counter starts at `+00:00` and increments every second.
3. Editing while a task runs counts toward active time; task timer and bank reflect wall time spent editing.
4. Waiting before a scheduled task starts does not advance active time and does not by itself change bank.
5. Completing a task snapshots actual wall-clock active time, shows one split flash, and updates bank.
6. Negative split/bank displays green with a minus sign; positive displays red with a plus sign; zero displays neutral.
7. A manually checked task without timer data contributes `actual = planned`, split `±0:00`.
8. Back-to-back task overrun keeps the same positive bank through the next task.
9. Planned-gap overrun holds bank during the gap; starting the next task at its anchor recovers bank; starting late carries the remaining lateness.
10. Projected interval for the running task uses remaining active time from now-cursor; untimed future tasks flow sequentially; future anchors create wait gaps; missed/pushed anchors mark interval labels red.
11. Entering edit never modifies the draft; previous bare time lines and user inline anchors remain unchanged; no current-time lines accumulate.
12. Visual now separator appears only as non-editable overlay chrome between completed and pending tasks and never changes textarea value, line layout, caret, or selection.
13. Reload restores remaining time and results; bank recomputes from persisted done tasks; Undo/Restart update bank consistently.
14. No reset control or reset data exists.
