# Drag stops from the Scheduler: design

Amends [2026-12-06-editing-and-visuals-design.md](2026-12-06-editing-and-visuals-design.md) (Drag rule, Terms "slack before / slack after" and "cause"). Replaces plan 2's exact slack (`src/core/slack.js`, kept on branch `exact-slack` for reference).

## Intent

A drag must never make an edge late or create a conflict, and it must say why it stops. Exact slack under "the others stay where they are unless pushed" needed special rules (lockstep, groups, per-edge resize stops) and still approximated. The Scheduler already knows the answer, so drags ask it.

Goals: correct stops for moves and resizes, a named cause, a responsive page at 300 entries. Non-goals: exact slack for display; faster scheduling (incremental scheduling is a later option behind `Core#preview`). Anti-goals: a drag that stops early or late because of an estimate; a page that freezes on fast drags.

## Approaches

- **A. Check every snap step on each pointer move.** Simplest; a 10-step jump at 300 entries blocks for about 0.5 s (one schedule is 47 ms, measured).
- **B. Check steps within a time budget per frame (picked).** The preview trails the pointer and catches up. The dragged bar itself follows the pointer as today (magnetic map, rubber band), so the lag shows only in the pushed entries.
- **C. Incremental scheduling.** About 2–4× faster for moves (guess), no gain for resizes, and a 10-step jump still costs 100–250 ms. Deferred: it would speed B up without changing it.

No bisection: lateness is not monotone in drag distance, so every step between two pointer positions is checked.

## Design

**Stepping (input).** The drag keeps an accepted position (the last checked step) and a target (the pointer's snapped position). A `requestAnimationFrame` loop steps the accepted position one snap step toward the target with `Core#preview`, as many steps as fit in about 8 ms, at least one per frame. At 300 entries one step costs about 47 ms, so pushed entries then update at about 20 fps. The loop pauses when the accepted position reaches the target or a step is refused, and resumes when the target changes. A step is refused when it creates a new problem (below) or when the dragged edge does not land where the step asked (a `+` placement giving way, the earliest allowed start, the latest allowed end for an entry scheduled from its end, a gap at zero under `move_writes: 'gap'`, minimum length). Its cause is recorded. On release, the remaining steps up to the drop are checked at once, then the accepted edit is requested and the bar settles there. Moves, both resize edges and (later) gap handles use the same loop. Progress drags stay unchecked, as today. (My call.)

**Feel.** The dragged bar follows the pointer as today. The rubber band starts only once a step is refused, measured from the accepted position. Settling and glide use the accepted position.

**New problem (core).** `Core` keeps the problems of its last schedule. `Core#preview` returns, besides what it returns today, `problems`: those `late` and `conflict` problems of the preview that are not among them. A problem is the same when its code, ids and (for `late`) limit and edge match, and a `conflict` when its set of limits matches; so a bar already late that gets later does not stop the drag. (Consequence of "new"; my call.) `late` problems gain the `limit` and `edge` they already compute; `conflict` problems gain their limits.

**Cause.** The first new problem of the refused step: for `late`, the missed limit on that entry's edge; for `conflict`, its first limit on the dragged entry, else its first limit. Drawn with both cause shapes of `Bars#_drawDragCause` from `exact-slack`. For a step whose dragged edge does not land where asked: the limit that set where it landed.

**Slack for display (core).** An estimate with no guarantee (user, 2026-12-07: keep it simple, judged by feel); drags stop exactly regardless. It may overstate across availability gaps (a working day pushed over a weekend) and where followers move earlier with the bar.
- after: the least distance, over the entry and every entry pushed through its `earliest` anchors (transitively), from its scheduled edge to its own `latest` limits, anchors resolved against scheduled edges;
- before: the least of the distance to the earliest allowed start and, for every entry with a `latest` anchor on this entry's edges, its distance to that limit.

`slackOf` returns `{ before, after }`; critical stays "slack after ≤ 0".

**Carried over from `exact-slack`.** Cherry-picked: `bbe7ee8` (Temporal equality tester). Reused as acceptance tests: `test/core/drag_stops*.test.js` (a stopped drag makes nothing new late), rewritten against the stepping. Rewritten with the old code as reference: the placement writer (`resolvedLimits`, `allowedEdgesOf`, `#placementAt`), the `outside-slack` rejection, both cause shapes. Not carried: `src/core/slack.js` and the clamp's slack stops. The plan 2 ledger gets a note that its Task 3/4 commits are on `exact-slack` only.

## Tests

- Core: `preview` reports only new problems; same-problem key (a conflict keeps its key from step to step); `late` and `conflict` carry their limits.
- Stepping: refuses a step whose dragged edge gives way; release checks the remaining steps and drops where the pointer was let go when they are fine; stops at the first refusing step even when a later step would be fine (non-monotone case); a fast jump checks every step; resumes when the pointer returns; release requests the accepted edit; the frame budget runs at least one step.
- Slack: the estimate matches where stepping stops on simple chains without availability gaps.

## Docs

`decisions.md`: drag stops from the Scheduler over exact slack (reasons above; rejected: exact slack, bisection, A, C for now), display slack as an estimate without guarantee (rejected: a safe understating estimate, too complex for now). `architecture.md`: Terms "slack before / after" (an estimate) and "cause", `Core#preview`'s `problems`.

## Left to the builder

Frame budget value; keep `slackOf` out of `Core#preview`'s per-step cost; how the loop hands over to `_showDragged`, whether `Core` exposes the snap step or input derives it from `snap`.
