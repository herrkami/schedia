# Editing and visuals: design

Project 2 of 3 of the range model, after `2026-12-06-windows-design.md` (project 1, limits and windows) and the `input/` split. Project 3 (preferences and policies) follows.

## Intent

Project 1 computes a window per edge, but the chart still shows only slack after a bar, arrows that only say "these entries are tied", and drags that jump from snap step to snap step. The user wants the chart to show what the plan says and to feel good under the hand:

- slack on both sides and the user's gaps visible, gaps editable on purpose;
- arrows that say which edges are tied and how;
- a drag that glides, gives where its slack ends and carries its dependents smoothly;
- a chart without scrollbars that scrolls while dragging.

**Gaps are the user's, slack is everyone's.** A gap is set on purpose and means something (5 minutes to prepare, a day for the paint to dry). Slack is free time any drag or upstream change may use. So a bar drag uses slack and never touches a gap; gaps change only through their own handles (or, if the user opts in, through the drag rule `move_writes: 'gap'`).

## Goals

1. Slack drawn on both sides of the bar.
2. Gaps drawn as faint bars attached to their edge, with handles to edit them.
3. Edge-to-edge arrows, as an option beside today's.
4. Hover texts for arrows and gaps naming their limit.
5. A placement: a move writes where the bar sits in its slack (default) or rewrites a gap; it never adds a limit.
6. Drag feel: magnetic mapping, rubber band where the slack ends, gliding dependents and arrows, settling on release; for move, resize and progress drags.
7. Hidden scrollbars; auto-scroll near the edges while dragging.

## Non-goals

- `prefer` beyond placement, conflict policies, push-to-now, a modifier key that flips the drag rule for one drag (project 3).
- Gaps with holes; gaps that are not anchors' (a time limit has no gap).
- Vertical reordering of rows by drag.
- Touch-specific gestures beyond what the mouse handlers already do.

## Anti-goals

- Arrows routed around slack lines in staircases (the user rejected it): arrows may overlap slack lines piecewise.
- Arrows that draw slack, or slack drawn as part of arrows (tried, confusing): arrows connect edges, slack lines show slack.
- Gaps in a highlight colour or as part of the arrows.
- A drag that silently rewrites a gap under the default rule.
- Animation that lets arrows, marks or labels drift from their bars.

## Constraints

- Layers as today: `render/` draws (including drawing over time), `input/` turns gestures into edits and calls render's draw methods, `core/` stays headless. Nothing imports `input/` but the facade.
- Renderer and interaction settings are facade options (snake_case, like `popup_on`), resolved with defaults in `view_modes.js`. The drag rule is the Planner's and reaches it through the Core.
- Record decisions in `doc/dev/decisions.md`; tests with every feature.

## Approaches

For the motion (gliding bars, arrows, marks, rubber band, settling):

1. CSS transitions on the bar groups, as in the spike. Cheap, but arrows and cause lines live in other layers and cannot follow a CSS transform; they jump or lag. Rejected.
2. **A small animation loop in render** (chosen). Each bar has a target and a shown position; while anything moves, each animation frame advances shown positions toward targets with a damped spring and redraws only the moving bars and the arrows touching them. Input sets targets and the dragged bar's offset. With `drag_snap: 'step'` the loop never runs.
3. Animating whole layers (e.g. translating the SVG during auto-scroll). Covers scrolling only. Rejected.

The user picked 2 and asked for the work in two plans (below).

## Terms

New and sharpened terms (to be added to the Terms in `architecture.md`):

- **placement** (field `placement`): where a bar sits in its slack, written by a drop. `'+2d'`: the scheduled start 2d after the earliest allowed start; `'-2d'`: the scheduled end 2d before the latest allowed end. Measured in available time, like slack (elapsed time for milestones). Never a limit: it narrows nothing and gives way rather than make the bar late. ("Place" is freed for it: the Scheduler step `placeEntry` / `placement.js` is renamed to scheduling, see Plans.)
- **earliest allowed start / latest allowed end**: the earliest start / latest end an entry's own limits allow, anchors resolved against the anchored entries' scheduled edges (not their windows). What the placement is measured from and where the Scheduler puts an entry without one.
- **slack before / slack after**: how far a drag can move the bar earlier / later, with the other entries where they are scheduled (dependents pushed along as a drag pushes them), before it reaches its earliest allowed start or an edge, its own or another entry's, becomes late. (User, 2026-12-07: slack is the usable slack.) Today's `slackOf().earlier` / `.later` measure to the window, which resolves anchors against the other entries' windows and so counts on them moving too (a bar could show slack and be late at once); `slackOf` changes to this rule and its fields are renamed `before` / `after`. The window stays as computed (conflicts); it is not drawn.
- **critical**: slack after is zero or negative, now the usable slack after (a bar is critical when moving it would make it or a dependent late).
- **cause**: of a drag stop, what ends the slack: the limit that sets the earliest allowed start, or the latest limit an edge (own or another entry's) would miss. Window sides keep their causes.
- **gap bar**: the faint bar that draws a gap next to its limited edge.
- **slack line**: the dotted line with a tick that draws slack in the entry's row.

## The look

Decided with mockups (`.superpowers/brainstorm/`, screens `gaps-v3.html` and earlier).

### Gaps

- A gap is drawn as a **very faint bar** in the bar's colour, same height and corner shape as a task bar, with a small waist (a few px of space) between gap and bar, in the row of the entry whose limit it is.
- Drawn on the outer edges only (first start, last end), for `after` anchors in the start's `earliest` and `before` anchors in the end's `latest`, the cases where the gap is a buffer outside the bar. It is attached to the limited edge and moves with the bar: before the start (`[start − gap, start]`) or after the end (`[end, end + gap]`). Gaps that would lie inside the bar (`end.earliest: 1d after X`, `start.latest: 1d before X`) and gaps on inner PlannedSlot edges get no gap bar, and neither do `before` anchors in `earliest` and `after` anchors in `latest` (they allow overlap rather than demand a buffer); those show only their arrow and hover text. (My call.)
- A gap measured in a TimeSet (`in`) is drawn over the calendar span it covers next to the edge (`takeBefore` / `take` from the edge).
- Several anchors with gaps on one edge: each draws its gap; overlapping faint bars may darken. (My call.)
- A gap label (`1d`) inside the gap bar when it fits, in the muted text colour.
- Milestones: gaps on either side of the diamond. Groups: no gap bars (they cannot be dragged).

### Slack

- Today's slack line on **both** sides: slack before and slack after the bar.
- Slack is the usable slack (see Terms). A drop writes a placement, not a limit, so slack stays as the limits, gaps and the other entries' schedule set it. Example: Content with `placement: '+2d'` after "1d after Design's end" shows 2d slack before.
- Each line starts at the outer end of the bar's gap bar on that side, or at the bar edge without one, and its tick sits where that side's slack ends, shifted by the gap, so the line's length always equals its label. (My call.)
- No line when the slack is zero or negative (negative stays the late mark's job).
- Labels: `1d` on both sides, the side shown by position (replacing `+1d slack`; a sign would read as negative slack or as a placement), shown when they fit. (My call.) The bar's hover text names both: `Content has 1d slack before and 2d slack after.`
- Critical (outline): slack after ≤ 0 (see Terms).

### Arrows

- Option `arrows: 'edges' | 'entries'`, default `'edges'`. `'entries'` is today's drawing (one arrow per tied pair).
- `'edges'`: one arrow per anchor limit (inner PlannedSlot edges included), from edge to edge. It leaves its first point and enters its last point horizontally, with small curves, using today's routing algorithm (including the loop when the target lies left of the source); it may overlap slack lines.
- Endpoints: the anchored edge (the other entry's edge) and the limited edge, or the outer end of the limit's gap bar when it has one.
- Direction runs forward in time: for an `earliest` anchor from the anchored edge to the limited edge; for a `latest` anchor from the limited edge to the anchored edge.
- Style: solid for `earliest`, dashed for `latest`. Arrowheads smaller than today.
- Group limits keep their arrows in both modes, as today.

### Hover texts

- Arrow: the limit by entry names, e.g. `Content starts at least 1d after end of Design.` / `Content ends at least 1d before start of Launch.`
- Gap bar: the same sentence plus `Drag its handle to change the gap.`
- Uses `describeLimit` and entry names, as the late mark does.

## Editing

### Placement

- Spec: `placement: '+2d' | '-2d'` on the entry (tasks and milestones; groups cannot be moved). Absent means today's rule: as early as possible, or as late as possible for an entry scheduled from its end.
- The Scheduler starts the bar that much available time after the earliest allowed start (`+`, `take`) or ends it that much before the latest allowed end (`-`, `takeBefore`), and gives way where that would make the bar late. Effort is then scheduled from there as today.
- Relative, so it moves with its anchors: when Design moves, Content keeps its 2d after the instant its anchor sets.
- A `+` placement on an entry without an earliest start, or a `-` one without a latest end, is ignored (with a problem; code left to the builder). (My call.)
- Pulled forward from project 3 (`decisions.md` deferred "preference offsets" there); record the change.

### Drag rule

- Option `move_writes: 'placement' | 'gap'`, default `'placement'`. A Planner option; the facade passes it to the Core, which hands it to the Planner (and to the preview's copy).
- `'placement'` (default): a move writes the entry's placement: `+` for an entry with earliest limits, `-` for an entry scheduled from its end. Limits and gaps stay; the bar uses its slack.
- **Only when the placement cannot be relative** (no limit to measure from) does a move write a date, as today (fixed `start.earliest`). (User, 2026-12-07.) Every scheduled entry has the side it is scheduled from (without it, it is `missing-limit` and has no bar), so this does not arise today; the rule stays as the fallback.
- The drag stops where the slack ends, on both sides (cause line and rubber band): `Planner#clamp` stops at the earliest allowed start (whatever sets it: own time, anchor, pushed through PlannedSlots) and where an edge would become late. A move can no longer make a bar late; that takes editing a limit. (Consequence.) The rejection `before-anchor` becomes `outside-slack` (a move or resize past where the slack ends).
- `'gap'`: a move changes the gap of the own anchor that sets the earliest allowed start (or the latest allowed end for an entry scheduled from its end) by the moved distance, measured in that gap's TimeSet or calendar time; the placement stays. Moving toward the anchor shrinks the gap to zero, then the drag stops (cause line). If an own time sets it, the move writes the placement as under `'placement'`. (My call.)
- Resize and progress drags are not affected by the option.

### Gap handles

- **The bar follows its gap** (user, 2026-12-06). The handle sits at the waist between gap bar and bar (cursor `ew-resize`, visible on hover like today's resize handles).
- Dragging it away from the anchor makes the gap larger and moves the bar with it; toward the anchor makes it smaller, down to zero, where the drag stops (cause line). The gap's outer end stays at the anchor side.
- The bar follows only while this anchor sets the earliest allowed start (or latest allowed end); when another limit sets it, the gap grows toward it and the bar moves once the gap passes it. (My call.)
- The request is a new Planner edit: `{ type: 'gap', id, edge: 'start' | 'end', list: 'earliest' | 'latest', ref: '<id>.<start|end>', gap }` identifying the anchor limit on the entry's first start / last end (`ref` as the code names an anchor's target). The Planner rejects it with `unknown-anchor` (new) when the edge has no such anchor, `non-exact-gap` for a gap in months or years and `invalid-edit` for a negative one; granted, it writes the new gap (keeping `in`) and reschedules. The facade accepts `gap` as a spec duration (`'2d'`).
- Snapping and feel as for other drags (snapped to the snap step, measured in the gap's TimeSet when it has one).

## Drag feel

All renderer options.

- `drag_snap: 'magnetic' | 'step'`, default `'magnetic'`. `'step'` is today's behaviour and the low-compute fallback (no animation loop).
- `'magnetic'`: the shown position of the dragged edge (bar start for a move, the moving edge for a resize, the progress end for progress, the waist for a gap handle) is `x − (p / 2π)·sin(2πx / p)` around the nearest snap point, where `x` is the pointer-driven position and `p` the snap step in px at that point. Stable on snap points, sensitive halfway. Previews and the released edit still use the nearest snap point.
- `drag_rubber: true | false`, default `true`: past where the slack ends the dragged edge follows the overshoot `d` damped as `sign(d)·L·c·|d| / (L + c·|d|)` (`c = 0.55`, `L` about 120 px) instead of stopping dead; the cause line and label show as today. On release it settles back. Applies to rejected drags too (a rejected drag shows nowhere else).
- `glide: true | false`, default `true`: bars that a preview moves (dependents, groups) and bars returning when a preview ends glide to their new place instead of jumping; arrows, slack lines, gaps, marks and labels move with them.
- Release: the dragged bar settles from its shown position onto the snapped result with a damped spring (slight overshoot, as in the spike).
- `prefers-reduced-motion: reduce` behaves as `drag_snap: 'step'`, `glide: false`. (My call.)

### Animation loop (render)

- A `Motion` component in `render/` keeps, per bar, a shown offset from its drawn position and a spring state. `requestAnimationFrame` runs only while some offset is non-zero or moving, and stops when all are settled.
- Each frame redraws the moving bars' positions and the arrows touching them from shown positions (bars, gaps, slack lines, marks and labels belong to the bar group and move with it; arrows are recomputed).
- Input calls render: `bars.setDragOffset(id, px)` each pointer move (magnetic or rubber offset of the dragged bar), and the preview's target changes start glides. A full render cancels all motion.
- Spring constants: left to the builder; the spike's feel (settle about 200 ms with a slight overshoot; glides about 140 ms) is the target.

## Scrolling

- `scrollbars: false | true`, default `false`: the chart container hides its scrollbars (`scrollbar-width: none` and the WebKit pseudo-element); wheel, touchpad and keyboard scrolling keep working.
- Auto-scroll while dragging (any drag type): when the pointer is within about 40 px of the container's left or right edge, the container scrolls horizontally with a speed growing with depth into that zone, per animation frame. The pointer's chart position is computed with the scroll included, so the dragged edge stays under the pointer and previews keep updating. Stops on leaving the zone or releasing. (Vertical auto-scroll when the container scrolls vertically: left to the builder.)

## Plans

1. **Drag feel and scrolling:** the `Motion` loop, `drag_snap`, `drag_rubber`, `glide`, release settling, arrows gliding (today's `'entries'` arrows), resize and progress feel, hidden scrollbars, auto-scroll. Throws away the spike branch `spike/drag-feel`.
2. **Slack, gaps and arrows:** rename the Scheduler step (`placement.js` / `placeEntry` and "placed" in `architecture.md` and README → scheduling; dated records, `decisions.md` and the specs, keep their wording with a note in `decisions.md`), placement (spec, Scheduler), usable slack in `slackOf` (fields `before` / `after`), `move_writes` and the clamp where slack ends, slack lines on both sides with labels and hover text, gap bars, gap handles and the `gap` edit, edge arrows and the `arrows` option, hover texts. Gap-handle drags use plan 1's feel.

## Tests

- Pure helpers: the magnetic map (stable at snap points, continuous at halfway, monotone), the rubber function, the spring step (settles, overshoot bounded), gap and slack geometry (positions for `after`/`before`, `earliest`/`latest`, TimeSet gaps), arrow endpoints and styles per limit kind.
- Placement: `+` and `-`, in available time, follows a moving anchor, gives way rather than make the bar late, ignored with a problem without a limit to measure from.
- Slack: never positive while the bar is late; a latest anchor resolves against the anchored entry's scheduled edge (the "Limits, slack and late" demo case: Translate late and showing 5d slack must show none); pushing dependents counts their slack; another entry's latest limit on this bar's edge ends slack before; slack before equals the placement when nothing else stops it.
- Planner: a move writes a placement; clamp stops where slack ends on both sides (`outside-slack`); the `gap` edit moves the bar with its gap; `move_writes: 'gap'` (grow, shrink to zero then stop, TimeSet gap, an own time falls back to the placement, entry scheduled from its end); the `gap` edit's errors (`unknown-anchor`, `non-exact-gap`, `invalid-edit`, keeps `in`).
- DOM (happy-dom): options switch modes; `'step'` never starts the loop; a full render cancels motion; gap bars and both slack lines drawn with labels; hover texts on arrows and gaps; gap handle drag sends one `gap` request; auto-scroll scrolls when the pointer is held in the zone (fake timers / rAF stub); scrollbars hidden by class.
- Layers test (from the input split) stays green.

## Docs

- `architecture.md`: Terms (placement, earliest allowed start / latest allowed end, slack before/after as usable slack, critical, cause of a drag stop, gap bar, slack line), the Scheduler step renamed, Motion, the new options, gaps and slack drawing, edge arrows, the `gap` edit, `move_writes`, problems `outside-slack` (replacing `before-anchor`) and `unknown-anchor`; replace "makes room" in the Bars section.
- `decisions.md`: gaps are the user's and drags use slack; drops write a placement, not a limit (pulled from project 3); slack is the usable slack, against scheduled edges, and critical follows it (amends "Slack is `earlier` and `later`" and the clamp ruling); the Scheduler step renamed so "placement" names the field; gap bars attached to the bar; slack drawn on both sides and never by arrows; edge arrows as an option with `edges` default; magnetic sine map chosen over threshold and free snapping (tried in the spike); rubber band; animation loop over CSS transitions; scrollbars hidden by default.
- README: new options.
- Demo: the existing charts show gaps, both slack lines and edge arrows; one chart with switches for `arrows`, `drag_snap`, `drag_rubber`, `glide`, `move_writes`.

## Left to the builder

- Spring constants, waist width, gap opacity, arrowhead size, label fitting rules.
- How `Motion` is wired into `Bars` and `Arrows` (component boundaries), as long as render never imports input.
- Exact auto-scroll zone and speed curve.
- Whether `'entries'` arrows also get the smaller arrowheads.
- The fix for the known overlap of a bar's name with its late shade (deferred from project 1), if the new marks make it worse.

## Follow-ups (project 3)

- A modifier key flipping `move_writes` for one drag.
- `prefer` beyond placement, conflict policies, push-to-now, `resizeKeeps`.
