# Editing limits in the chart: design

Project 3 of the range model (decisions.md, "Roadmap: entries, time sets and contexts", step 8). Supersedes the gap handles and `move_writes: 'gap'` of [archive/specs/2026-12-06-editing-and-visuals-design.md](../archive/specs/2026-12-06-editing-and-visuals-design.md).

## Intent

Today a drag can change effort, placement, progress and gaps, but not what the user planned: the times in an edge's limits and the dependencies between entries. Planning a project in the chart needs both: move a milestone's date, set a task's start date, say "B follows A", rewire or delete that dependency, and give it an offset.

Goals: every limit of the first start and the last end of an entry can be written, added, rewired and deleted with the pointer; each gesture has one effect; the drawing says what is stored. Non-goals: reordering by dragging into another row and a `dropped` status (project 4); inner PlannedSlot edges; limits on groups by drag (groups change only through arrows); undo. Anti-goals: a gesture that silently writes something else than its handle suggests; a drop that moves bars the preview did not show.

## Approaches

- **A. Layer by layer.** First all core edits, test-first; then render and input in one pass. Needs no eyes on the demo until the end; picked first while the user was away, then dropped.
- **B. One gesture at a time, end to end (picked, user, 2026-12-08).** Each phase brings its core edit (test-first) and its UI; the user checks the demo after each, and lessons (feel, the look of terminals and offsets) flow into the later phases. Cost: more switching between layers, core edits possibly reworked. Order:
    1. Renames: gap → offset, shown offset → drag shift.
    2. Mod-drag on a bar handle writes a time limit; `effort_fit`.
    3. Offsets drawn on their arrows; mod-drag on an arrow terminal changes the offset (side flip past zero); gap handles and `move_writes` removed.
    4. Plain drag on an arrow terminal creates, rewires and deletes dependencies.
    5. The `conflicts` option.
- **After phase 2: B, then A (user, 2026-12-08).** With two ways to resize and the offset bars on top, the demo became hard to judge between phases. The remaining core edits (offset sides, wiring, `conflicts`) come first, then the drawing and the gestures in one pass, so terminals and arrows are designed once.

## Terms

- **offset** (renamed from gap): a non-negative exact duration of a dependency, in calendar time or in a named TimeSet; `after` / `before` says which way it lies. It belongs to the dependency, i.e. to its arrow, not to the entry. Signed offsets stay rejected (decisions.md, "Gaps instead of offsets"); only the name changes.
- **drag shift** (renamed from shown offset): the px a bar's drawn edges are shifted from their rest edges during a drag, settle or glide.
- **limit modifier**: the key that turns a bar-handle drag into a limit edit (Shift, my call; Alt moves windows on some Linux desktops, Ctrl-click is a context menu on macOS).
- **dependency** (renamed from anchor): a limit relative to another entry's edge, `{ after | before: '<id>.start|end', offset? }`, drawn as one arrow. **anchor** now means only the point: the edge a dependency hangs from (the anchored edge, `ref`). Why: "anchor" had drifted from the point to the connection and meant both. "Dependency" is the common name in Gantt charts and also reads right for `latest … before` ("A's end depends on B's start"); "relation" was rejected because it reads as a related topic (user, 2026-12-08).
- **terminal**: the end of an arrow at an entry's edge, where the arrow can be grabbed. **tail** = the anchor (`ref`), **head** = the limited edge (the entry holding the dependency).

## Gestures

| Handle                             | Plain drag                  | In the limit mode                        |
| ---------------------------------- | --------------------------- | ---------------------------------------- |
| Bar handle (start, end, whole bar) | as today: placement, effort | writes a time limit (see below)          |
| Offset handle (on the arrowhead)   | not shown                   | changes that dependency's offset         |
| Terminal (edge or arrow end)       | not shown                   | creates, rewires or deletes a dependency |
| Progress handle                    | as today                    | hidden                                   |

As built (2026-12-09): the limit modifier is the limit mode (`L` toggles it, Escape leaves it, Shift holds it; see "Time handles"). Everything this design edits lives there; outside it the chart looks and drags as before. A double-click on a set time handle removes the time, on an offset section or handle the dependency.

Gap handles and `move_writes` (option, Planner mode, `Core#setMoveWrites`) are removed.

### Time handles (phase 4, user, 2026-12-08)

After phase 2, plain and mod-drag on the same bar handle read as two ways to resize. In phase 4, while the limit modifier is held, the handle that writes a time sits where the limit is drawn:

- With slack on that side: at the end of the slack line; dragging moves that end.
- Without slack: at the bar's edge; dragging outward pulls a slack line out of it.
- Slack lines keep showing the entry's actual slack, not the slack its own times would leave. Where a dependency or a neighbour sets the bound rather than an own time, the dependency handles of this phase should show the difference; revisit at the checkpoint.
- Input tracks the modifier while hovering (today it is read at the press).
- Build it as an input mode (user, my call to follow): holding the modifier switches input into a limit mode, which also does the tracking above and keeps the limit gestures apart from the plain ones.
- Idea for later (user): holding the modifier switches the whole chart to a limit view that shows what it edits and hides the plain-drag handles.

### Mod-drag on a bar handle: write a time limit

Writes the time limit that sets the dragged edge (its cause, `allowedEdgesOf`), or adds one when a dependency or nothing sets it. Never touches dependencies or offsets. Whether it also changes the effort is the per-chart option `effort_fit` (see Options).

- Start handle: the time in `start.earliest`. End handle: the time in `end.latest`. Milestone: its one time, in the list that holds it (Delivery in the demo has `end.latest`).
- Which time: the own time that counts in the list (the latest in `earliest`, the earliest in `latest`) is replaced, also when a dependency sets the edge; without one, a time is added. Dragged short of a dependency, the drag stops there. An `at` lock stays `at` (both lists change together), for tasks as for milestones.
- Whole bar: writes both times (start and end), keeping the effort (user, 2026-12-08).
- A task may then hold a start time and an end time whose span differs from its effort. Under `effort_fit: 'flag'` the effort stays: a span too short shows as `late` (the end time gives way, as today; the drag does not stop for the entry's own lateness), a span too long as slack after; while dragging the end handle the bar stays and the limit line and slack line follow the pointer. Under `'fit'` the same edit also sets the effort to the span in available time (the bar follows the handle, like a resize). This also covers an entry scheduled from its end: writing its start time no longer turns its end time into a mere deadline without showing it.
- The edge lands at the pointer: the placement on that side is cleared (my call; otherwise the bar lands a placement away from where it was dropped).
- Edge set by a dependency: dragged past the dependency, the new time sets the edge (`earliest: [after A.end, day 7]`); dragged short of it, the drag stops where the dependency holds and the cause line names it (as all drag stops, decisions.md "Drag stops come from the Scheduler").

```
B.start earliest: after A.end
A  ██████┃
         └──▶┃██████ B
mod-drag ┃ later    → earliest: [after A.end, day 7]   the time sets the edge
mod-drag ┃ earlier  → stops where the dependency holds
```

### Drag on a terminal: wire

In the limit mode (as built, 2026-12-09; the first draft had it as the plain drag).

- **Create**: drag from an edge terminal (a ring outside each bar's start and end, a milestone's one) to another entry's edge terminal. The drag starts at the edge that decides and drops on the edge that follows. The type comes from the pair of edges:
    - end → start: `earliest … after` ("B follows A")
    - start → end: `latest … before` ("A ends before B starts")
    - start → start, end → end: by position at the drop, a later target gives `earliest … after`, an earlier one `latest … before`
    - Offset 0. Nothing else is written; what moves is the Scheduler's business (see Options, `conflicts`).
- **Rewire**: drag an arrow's tail or head terminal onto another edge. The type (list and side) is derived again from the new pair; the offset and its TimeSet stay.
- **Delete**: drop a terminal on empty space.
- Refused: a removal or rewire that leaves an entry without a limit to be placed by (`missing-limit`).
- Self-dependencies and dependencies that would close an `earliest` cycle are refused (the existing `cycle` problem).

```
create   A ██████┃●───────▶●┃██████ B        drag from A.end, drop on B.start
                                            B.start earliest: after A.end
```

### Drag on an offset handle: offset

As built: the offset handle on the arrowhead at the bound, in the limit mode (the first draft had a mod-drag on the head terminal).

Changes the offset of exactly that dependency; other dependencies on the edge stay. Past zero the side flips (`after` ↔ `before`) and the offset grows the other way, so "B starts 2d before A ends" is reachable. The stored offset stays ≥ 0.

```
B.start earliest: 1d after A.end      → drag past zero →   B.start earliest: 2d before A.end
A  ██████┃                                                 A  ██████████████┃
         ├─1d─▶┃████ B                                                ┃████ B
                                                                     ◀─2d─┤
```

## Drawing

- An offset is drawn as a section of its own arrow, labelled (`1d`), the same for outward and inward offsets; a zero offset is a plain arrow. The gap bars attached to edges (`gaps.js`, `--g-gap-opacity`) go.
- **Picked (user, 2026-12-08, mockup B with one change):** the arrow keeps its route (`edgePath` / `latestEdgePath`) and runs to the anchor's x, level with the limited bar's middle; from there the offset section runs at its real span to the bound, with a tick at the anchor, its label above, and an arrowhead at the bound; a dotted line runs on from the bound to the edge. An inward offset (`earliest … before`, `latest … after`) would run through the bar, so its arrow enters below the bar, label below. Several arrows into one edge spread evenly over the bar's height (inward ones stack in lanes below it), ordered so they do not cross. The offset handle sits on the arrowhead at the bound. Arrowhead tips stay 3px clear of what they point at. A dropped dependency is red and dashed.
- Terminals (picked, user 2026-12-09: E1, A1, W2): rings in the handle colour, only in the limit mode and always shown there; edge terminals outside each bar edge, arrow terminals on the arrow near its tail and before its arrowhead. Open: edge and head terminals overlap at mid height, tail terminals stack where arrows share a tail.
- Slack lines start at the bar's edge (no gap bar to start from) and stay at the bar's bottom.
- During a wiring drag: a dashed rubber band from the tail to the head, the moving end at the pointer; the target terminal turns blue; a label names the limit the drop writes, or the refusal in red; the preview shows what the dependency moves.

## Core edits (Planner)

Replace the `gap` edit; all keep the placement unless said otherwise, and step through `Core#preview` like moves.

- `time { id, edge, instant }`: writes the time limit that sets `edge` (or adds one, see above) and clears the placement on that side; `edge: 'both'` with `instant` the new start writes both times and keeps the effort. Under `effort_fit: 'fit'` (a Planner mode, like `move_writes` was; the Scheduler never writes `planned`) a single-edge `time` also sets the effort to the span between the two times in available time, checked against the minimum length like a resize.
- `depend { id, edge, ref: { id, edge } }`: adds a dependency with offset 0 to the first start / last end of `id`; list and side come from `dependencyTypeFor(tail, head)` (the rules under "Plain drag on an arrow terminal"). `cycle` and `unknown-ref` as for `add`.
- `undepend { id, edge, list, key }` and `rewire { id, edge, list, key, to: { head: { id, edge }, tail: { id, edge } } }`: remove or retarget one dependency. `rewire` is atomically `undepend` + `depend`; list and side are derived again from the new edge pair (they may flip from `earliest` to `latest`), the offset and its TimeSet stay (my call). The rubber-band arrow shows the derived type before the drop. `key` identifies a dependency within a list by `ref`, edge **and side** (today's `gap` edit cannot tell an `after` and a `before` to the same edge apart; with side flips it must).
- `offset { id, edge, list, key, offset }`: `offset` is signed here only as edit input; a negative value flips the side and stores its absolute value. `offsetAt(key, instant)` replaces `gapAt` and returns the signed value instead of refusing below zero.

## Options

Two per-chart facade options (user, 2026-12-08), each defaulting to the first value:

- `effort_fit: 'flag' | 'fit'` (Planner): what a time edit does to the effort when a task holds a start and an end time (see "Mod-drag on a bar handle").
- `conflicts: 'resolve' | 'flag'` (Scheduler): what gives way when limits leave a window empty. A global switch with no memory of which limits were edited (my call; per-limit flags would change the spec format). Resolves the open issue "configurable conflict policies" (doc/dev/issues.md).
    - `resolve`: policy A as today: `earliest` limits win and move the entry, contradicting `latest` dependencies give way and the holder is `late`.
    - `flag`: an entry's own times win; a dependency that contradicts them gives way, is drawn red and reported. An edge with no own time still follows its dependencies, so a bar without an own time moves in either mode. Drags stop at a new flag as at a new `late`.

```
B.start at: day 2, new arrow A.end → B.start (A ends day 5)
resolve:  B moves to day 5, late against its at
flag:     B stays at day 2, the arrow is red: "starts 3d before A ends"
```

Feasibility (guess, checked while planning): conflicts already drop the contradicting `latest` dependencies and rerun the pass (`windows.js`); `flag` drops the contradicting dependencies instead.

## Renames (first, mechanical)

- gap → offset everywhere: spec field (`{ after: 'A.end', offset: '1d' }`, `offset: { duration, in }`; the string form `'1d after A.end'` is unchanged), the `gap` edit, `gapAt`, `non-exact-gap` → `non-exact-offset`, `shiftByGap`, gap bars and handles (removed later anyway), Terms in architecture.md, decisions.md headings stay as history but new text uses offset. No alias (backward compatibility not required).
- shown offset → drag shift: `showOffset` → `showDragShift`, `shownOffset` → `dragShift`, `clearOffset` → `clearDragShift`, `Bars#setDragOffset` → `setDragShift`, `offsetsTo` → `dragShiftsTo`, motion keys; architecture.md "Motion and shown offsets".
- `doc/dev/data_model.json` and the demo specs follow.

## Tests

- Core, test-first: each edit (grant, each rejection, side flip at zero, key with side, rewire to another head, cycle refusal, placement cleared by `time`), both values of `conflicts` and of `effort_fit`, the renamed spec field round-tripping.
- Render and input: `pnpm look --drags` on the changed charts and the user's check of the demo; regression tests later, on request.

## Left to the builder

The terminal and offset look (proposed as mockups), hover hit areas, terminal spacing when several arrows meet one edge, the exact problem codes and messages of the new edits, plan order within the two layers.
