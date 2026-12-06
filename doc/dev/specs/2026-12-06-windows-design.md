# Limits and windows: design

Branch: `refinement`. Project 1 of 3 of the range model; supersedes `2026-12-06-arbitration-policies-design.md` and its plan. Projects 2 (editing and visuals) and 3 (preferences and policies) follow.

## Intent

Today the plan data mixes intuitive words (`from`, `until`) with abstract ones (bound, reference, offset), a drag invents fixed dates beside references, and the scheduler's three one-directional phases need special cases (the `movesWith` rule, now pushing work) that decide conflicts implicitly. The user wants:

- plan fields whose names explain themselves;
- one kind of duration (an amount of time measured in a TimeSet) instead of effort plus offsets;
- a computed **window** per edge: everything an entry can do without breaking its limits; scheduled is one position inside it;
- conflicts decided by a named rule, later configurable, not by phase order.

## Vocabulary

Three layers:

| Layer | Written by | Meaning |
|---|---|---|
| planned | user | how it should happen: effort and limits |
| window | computed | what can happen: earliest and latest of every edge |
| scheduled | computed | what will happen: a position inside the window |

Terms (replace the old ones in `architecture.md`):

- **edge**: `start` or `end` of an entry or PlannedSlot.
- **limit**: one item in an edge's `earliest` or `latest` list; a date or an anchor.
- **anchor**: a limit relative to another entry's edge: `{ after | before: '<id>.start|end', gap? }`.
- **gap**: a non-negative duration between the anchor and the edge, measured in calendar time or in a named TimeSet.
- **window**: per edge, the earliest and latest instant all limits allow.
- **cause**: what sets one side of a window: an own limit or another entry's edge.
- **conflict**: limits that leave a window empty; named by the limits involved.
- **slack**: `earlier` / `later`, the distance from the scheduled edges to the window's earliest start and latest end.
- Unchanged: entry, PlannedSlot, ScheduledSlot, effort, done effort, remaining effort, critical, now, preview, availability, TimeSet. New from the dropped arbitration step: **overdue effort** (remaining effort scheduled before now).
- Retired: bound, reference (as a term for a limit), offset, `from`, `until`, `latestEndSetBy`, `movesWith`, limit as the Planner's name for a drag stop (becomes the drag's **cause**).

## Plan data

```js
{
    id: 'content', name: 'Write content', effort: '2d',
    start: { earliest: { after: 'design.end', gap: '1d' } },
    end:   { latest: [{ before: 'launch.start', gap: '1d' }, '2026-12-17'] },
}
```

- An entry has `start` and `end` (inline, one PlannedSlot) or `planned: [{ effort, start, end }, ...]`. Each edge spec: `{ earliest?, latest? }` or `{ at }`; a value is one limit or a list.
- `at: X` is shorthand for `earliest: X, latest: X` (a lock). `at` together with `earliest` or `latest` on the same edge is `invalid-spec`.
- A limit is a time (as today: Temporal value, ISO string, plain date; a date-only value is the start of that day) or an anchor.
- Anchor forms:
  - object: `{ after: 'design.end', gap: '1d' }`, `{ before: 'launch.start', gap: { duration: '1d', in: 'office' } }`;
  - string: `'design.end'` (= `after`, no gap), `'1d after design.end'`, `'1d before launch.start'`.
  - A bare id is `.end` after `after` and `.start` after `before`.
  - `gap` defaults to zero; it must be non-negative and exact (no months or years), else `invalid-spec`. `in` names a TimeSet from `timeSets`; an unknown one is `unknown-time-set`. Without `in`, the gap is calendar time.
- `formatState` writes the string form where it suffices (no `in`), else the object form; single-item lists as the item; a lock as `at`.
- Meaning (`E` is the entry's edge, `A` the anchor edge, `g` the gap):

| In | `after A` | `before A` |
|---|---|---|
| `earliest` | E ≥ A + g | E ≥ A − g |
| `latest` | E ≤ A + g | E ≤ A − g |

  With `in`, `+ g` / `− g` move by `g` of that TimeSet's time (`take` / `takeBefore`).
- A task or milestone needs at least one limit on some edge; a group needs limits on both edges (`missing-limit` otherwise).
- Groups use the same fields, typically `start: { at: 'design.start' }, end: { at: 'launch.end' }`.
- Backward compatibility is not kept: `from`, `until` and the `<id>.end + 2d` syntax are removed (`invalid-spec` names the new fields).

## Window computation

Internal limit form: an `Instant`, or `{ ref, edge: 'start'|'end', side: 'after'|'before', gap: Duration, gapIn: string|null }`.

Rules on edge values. *Pushing* rules raise an earliest; *pulling* rules lower a latest:

| Rule | Pushes (earliest) | Pulls (latest) |
|---|---|---|
| own `earliest` limit | E.earliest ≥ limit | — |
| own `latest` limit | — | E.latest ≤ limit |
| anchor in `earliest` | E.earliest ≥ A.earliest ± g | A.latest ≤ E.latest ∓ g |
| anchor in `latest` | — (conflict policy A) | E.latest ≤ A.latest ± g |
| effort | end.earliest ≥ start.earliest + effort; start.earliest ≥ end.earliest − effort (end is a function of start, so an own `end.earliest` holds) | start.latest ≤ end.latest − effort; end.latest ≤ start.latest + effort (amended: so an own `start.latest` holds) |
| PlannedSlot sequence | next.start.earliest ≥ previous.end.earliest | previous.end.latest ≤ next.start.latest |

Effort is measured in availability (`take` / `takeBefore`), gaps in their TimeSet or calendar time. The rules from end to start apply to tasks and milestones only; a group's end follows its children.

**Conflict policy A** (user's pick, configurable in project 3): earliest limits win, latest limits give way. So an anchor in a `latest` list never pushes its anchor entry later; it only limits the entry that holds it.

Algorithm:

1. **Earliest pass:** apply the pushing rules until no earliest changes. The pushing rules follow the anchors in `earliest` lists, so their cycles are anchor cycles: reported as `cycle` (as today via `state.order()`), their members unplaced.
2. **Latest pass:** apply the pulling rules until no latest changes. A latest without any limit starts at a horizon (the latest earliest of all edges plus `SEARCH_LIMIT_YEARS`) instead of infinity, so a conflict cycle is found even when nothing in it has a fixed latest; a latest whose cause chain ends at the horizon is reported as `null`. A latest that keeps dropping (more updates than there are edges, as in Bellman-Ford) is in a **conflict cycle**: report it, drop the anchors from `latest` lists that lie in the cycle, and rerun the pass. Example: Translate starts after Draft's end, must end 2d after Draft's end, and needs 3d. Translate's `latest` anchor is dropped, so Draft's window is not affected. Translate is then `late` against that anchor. This replaces the `movesWith` rule.
3. A window with latest < earliest that is not part of a cycle (e.g. an own fixed `latest` before its earliest) is not a conflict problem of its own; the placement reports it as `late`.

Each window side records its **cause**: `{ limit }` for an own limit, `{ id, edge }` for another entry's edge it was propagated from, `null` for none. Ties go to an own limit, then the first in list order.

Now is not a limit in this project. It only marks overdue effort; pushing to now becomes a policy in project 3.

## Placement

In reference order — the order of the pushing rules, i.e. anchors in `earliest` lists only; an anchor in a `latest` list never orders or forms a cycle — each entry's PlannedSlots one after another, as today's final phase:

- A task or milestone with an earliest limit on its first start or its last end: as early as possible from its start's earliest (an own `end.earliest` raises the start so the end holds), where anchors resolve against the **scheduled** edges of their anchor entries. With only the last end's earliest (amended), the first start is where the PlannedSlots, taken back to back backward through availability from that end, begin.
- Without one: as late as possible from its end's latest (today's rule, until project 3 makes it a policy). An entry with only a `start.latest` has an end latest through the effort rule (amended), so it is placed this way too. Among entries the `earliest` anchors leave free to go first, an entry whose `latest` anchors point to unplaced entries waits for them (soft order), so such an anchor usually resolves against a scheduled edge. Only when `earliest` anchors force the holder first does a `latest` anchor to an unplaced entry use the window's latest instead.
- `late` checks of `latest` limits run after all entries are placed, against final scheduled edges.
- A task's done part comes first, its remaining effort directly after; nothing moves to now.
- A group spans from the latest of its resolved start `earliest` limits to the earliest of its resolved end `latest` limits, but not before the latest of its resolved end `earliest` limits (policy A: earliest limits win; a missed end `latest` is `late`). Anchors resolve against scheduled edges; availability is ignored, as today. A group with a fixed latest end besides its child writes `end: { earliest: 'launch.end', latest: ['launch.end', '2026-12-17'] }`; the anchor in `earliest` pulls the fixed date onto the child.
- An entry anchored to an entry placed as late as possible follows that entry's scheduled position.

Placement problems:

- `late`: an edge scheduled after its window's latest. One problem per missed own `latest` limit, including dropped conflict anchors. Messages: `<id> ends 1d after its limit 1d before launch.start` and `<id> starts …`. A task's start counts as missed only when available time lies between the limit and the start (a gap before the start equals starting at the limit in work time); milestones and groups compare calendar instants. Durations in messages are calendar time.
- `overdue-effort`: `<id> has <duration> of remaining effort before now`, `ids: [id]`.
- `no-available-time`, `non-positive-effort`, `non-exact-effort` as today.

## Entry outputs (written by the scheduler, not in the spec)

Only two: everything else derives from them.

- `scheduled` as today.
- `window`: `{ start: { earliest, latest, earliestCause, latestCause }, end: { … } }` for the entry (its first PlannedSlot's start, its last one's end). Instants or `null`.
- `latestEnd`, `latestEndSetBy`, `slack` (as a stored field) are removed.

Derived by core helpers (exported from `core/index.js`):

- `slackOf(state, entry) → { earlier, later }`, Durations or `null`, measured in available time (elapsed time for milestones): `earlier` from `window.start.earliest` to the scheduled start, `later` from the scheduled end to `window.end.latest`; negative when reversed. `null` for a missing window side, groups, cycle members and unplaced entries. **Critical** means `later` ≤ 0. Slack in the broad sense is the window itself.
- `overdueEffortOf(state, entry) → Duration | null`: remaining effort scheduled before now (`Core#now()`), from `scheduled`, `progress` and now.

## Problems

| Code | Replaces |
|---|---|
| `missing-limit` | `missing-bound` |
| `non-exact-gap` | `non-exact-offset` |
| `conflict` (new): `limits conflict: <limits by describeLimit>`, ids of the entries involved | — |
| `before-anchor` (Planner) | `before-reference` |
| `overdue-effort` (new) | — |

`late`, `cycle`, `unknown-ref`, `empty-group` and the rest keep their meaning.

## Planner (interim, until project 2)

- `move`: writes a fixed date into the first start's `earliest` (replacing any fixed one, keeping anchors), as `from` today. An entry without earliest limits gets a fixed `end.latest` instead, as today.
- `resize` as today, on the new fields.
- `clamp`: the drag stops at the latest resolved anchor in the first start's `earliest`; no now limit. The result's `limit` becomes `cause` (`{ instant, limit }`).
- `remove`: drops anchors to the removed entry.

## Render

- Reads `window` and the helpers `slackOf` and `overdueEffortOf`. The slack label stays `+2d slack` (from `slack.later`).
- Labels by entry names via `describeLimit(limit, timeZone, nameOf)`: `1d after end of Draft`, `1d before start of Launch`, `end of Draft`, a date. The late bound label reads `by 1d before start of Launch` for an own limit and `for Review` for another entry's edge.
- Render's "overdue" mark (ends after its latest end) is renamed **late**: classes, helpers and theme variables. The overdue-effort mark is new: from the end of the done part to now, label `2d overdue`, hint `<name> has 2d of remaining effort before now: record progress or move it later.`
- No window drawing yet (project 2).

## Approaches

1. **Propagate monotone rules until nothing changes** (chosen). Exact with availability and works in both directions. New core code built from `propagators.js`.
2. A plain Simple Temporal Network on calendar time, with placement correcting for availability. Rejected: windows would contradict placement wherever availability has gaps.
3. Keep the three phases and add `start.latest` and `end.earliest`. Rejected: the phases stay one-directional and need special cases for every new kind of limit.

## Goals

- The new planned vocabulary, end to end: spec, core, render, demo, docs.
- Windows with causes; conflicts named; conflict policy A.
- Now flagged (overdue effort), never enforced.
- The demo shows the same charts in the new vocabulary, plus one chart with a conflict and one with overdue effort.

## Non-goals

- Drawing windows, dragging gaps, placing inside the window (project 2).
- `prefer`, placement policies, configurable conflict policy, push-to-now (project 3).
- Gaps with holes (relative TimeSets with several intervals).

## Anti-goals

- Any special rule per kind beyond the effort rule (groups are locks, not a group rule).
- Keeping `from`/`until` as aliases.

## Left to the builder

- The data structure of the propagation (worklist or repeated sweeps), provided the passes terminate within `SEARCH_LIMIT_YEARS` and the update cap.
- Module split inside `src/core/` (e.g. `limits.js` for parsing-independent limit helpers, `windows.js` for the passes). Placement stays in `placement.js`.
- The exact wording of `conflict` messages.

## Follow-ups

- Next step after this project, before project 2 (user, 2026-12-06): split input handling (drag state, gesture → edit, preview/request, hover) out of `render/` into its own module `input/`. `render/` only draws; `input/` may depend on `render/`, never the reverse.
- Project 2: window drawing; gap segments shown on hover and draggable; what placing inside the window writes; arrow and gap hover shows the limit; offset handle = gap.
- Project 3: `prefer` and precedence; policies for conflicts (A or per-limit strength), entries without earliest limits, now (flag or push); `resizeKeeps`; a modifier for the drag's anchor.
