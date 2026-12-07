# Step 2: time sets

Status: design, 2026-12-05. Second of four steps in the open proposal *entries with planned/scheduled slots, time sets and contexts* ([decisions.md](../../decisions.md)). Builds on [step 1](2026-12-04-core-split-design.md); its Terms still hold.

## Terms

Added to step 1's Terms. Use these names exactly; no synonyms ("slot" alone, "piece", "period", "working time", "calendar") in code, docs or messages.

| Term | Meaning |
| --- | --- |
| **TimeSet** | A set of Intervals, possibly recurring. Holds only time, never entry data. |
| **Interval** | `{ start, end }`, `Temporal.Instant`s, half-open `[start, end)`, `start < end`. Used only as a member of a TimeSet. |
| **named TimeSet** | A TimeSet stored in State under an id, referenced by that id. |
| **availability** | The TimeSet in which effort may be placed. **Available time** is time in it; **unavailable time** is its complement. There is no separate "unavailability" set. |
| **effort** | Unchanged meaning: the amount of available time a PlannedSlot needs. Exact time: `1d` = 24 h. |
| **highlight** | A named TimeSet the renderer shades in a colour, with an optional label. Display only. |
| **shade** | A flat translucent rectangle drawn over one Interval (or a gap) in the grid or a bar. Replaces Frappe's hatch pattern. |

A ScheduledSlot has an Interval's shape but is not an Interval: it also points to its PlannedSlot.

## Intent

Weekends, holidays and office hours are today Frappe display options (`ignore`, `holidays`, `is_weekend`) that only paint the grid; the Scheduler ignores them. Step 2 replaces them with one interval algebra, TimeSets, used by the Scheduler (effort counts available time only) and by the renderer (hatching, highlights). TimeSets are the meeting point of supply (availability) and demand (scheduled time) that step 4's contexts build on.

## Goals

- `TimeSet` in `src/time/` with `contains`, `intervals`, `union`, `intersection`, `difference`, recurring weekly leaves, `always`, `never`.
- Named TimeSets and a State-wide `availability` reference in State and StateSpec, loaded and exported.
- The Scheduler places effort into available time only; an entry crossing unavailable time gets several ScheduledSlots.
- Resize requests carry instants; the Planner turns them into effort by measuring available time.
- The renderer shades unavailable time, the gaps inside a bar, and highlights; progress is drawn as a fraction of effort.
- All Frappe ignore/holiday/weekend code removed.

## Non-goals

- Contexts, capacity, per-entry availability (step 4). Until then every entry shares the State's availability.
- Free time ("availability − scheduled") as a Scheduler input: entries still may overlap. The algebra supports it; nobody uses it yet.
- Collapsing unavailable time out of the time axis. Unavailable time is shaded, not hidden.
- The Scheduler placing only the remaining effort after progress (step 3). Progress stays a Planner-written number; only its drawing changes.
- Recurrence beyond weekly (monthly, RRULE), a `wd` (workday) effort unit.
- Backward scheduling, constraint propagation (step 3).

## Anti-goals

- A TimeSet carrying entry data or display data (colours, roles, ids of PlannedSlots).
- A fixed expansion horizon: a TimeSet must answer for any range.
- `Date` or a recurrence library: Temporal only.
- Keeping a compatibility layer for `ignore` / `holidays` / `is_weekend`.

## Constraints

- Temporal only through `src/time/temporal_utils.js`; explicit `timeZone` everywhere.
- Layers as in step 1: `time/` ← `spec/`, `core/` ← `render/`. TimeSet lives in `time/` and knows nothing of entries or State.
- Problems are `{ code, message, ids }`, never thrown.
- Library stays agnostic of any host application.

## Approaches

- **A. Lazy expression tree (chosen).** Leaves: explicit Interval list, weekly pattern, `always`, `never`; nodes: union, intersection, difference. Expanded only for a requested range, so recurrence stays infinite; wall-clock leaves expand in their own time zone, handling DST per leaf. The spec form maps 1:1 to the tree. Costs a little code for the tree and Interval merging.
- B. Always materialized: a sorted Interval list, recurring sets expanded over a horizon at creation. Trivial algebra, but needs a horizon chosen in advance; breaks when scheduling or scrolling past it. Rejected.
- C. Like A with iCalendar RRULE leaves. More patterns, but a dependency built on `Date`, and weekly plus explicit lists cover the need. Rejected (YAGNI); an RRULE leaf can be added later without changing the algebra.
- Where availability lives: a Scheduler option holding an inline TimeSet, or a direct TimeSet reference on each entry. Chosen: a State-wide reference to a named TimeSet, so export carries it and step 4's contexts reference the same named TimeSets. A per-entry reference would duplicate contexts.

## TimeSet (`src/time/time_set.js`)

```js
TimeSet.always / TimeSet.never
TimeSet.of(intervals)                         // [{start, end}] or [[start, end]] of Instants
TimeSet.weekly(days, timeZone)                // { mon: [['09:00','17:00']], ... }, missing day = none
set.union(...others) / set.intersection(...others) / set.difference(other)
set.contains(instant) -> boolean
set.intervals(from, to) -> Interval[]         // clipped to [from, to), sorted, merged, non-empty
```

- Immutable. Operations build nodes; nothing is expanded until `contains` / `intervals`.
- `intervals` merges touching and overlapping Intervals, so the result is canonical (equal sets give equal lists).
- `weekly`: wall-clock times `HH:MM`, `end > start` within the day; `'24:00'` allowed as an end. Times in a DST gap or fold resolve with Temporal's `compatible` disambiguation. Day keys `mon`…`sun`.
- Measure (total available time in a range) and the search for the next available instant are helpers on TimeSet (`set.measure(from, to) -> Duration`, `set.next(instant) -> Instant | null` within a limit); names may be refined by the builder but must follow the Terms.

## State and StateSpec

State gains `timeSets: Map<id, TimeSet>` and `availability: TimeSet` (resolved, default `TimeSet.always`), plus the id it came from for export.

```json
{
  "timeZone": "Europe/Berlin",
  "timeSets": {
    "office":   { "weekly": { "mon": [["09:00","12:30"],["13:30","17:30"]], "tue": [["09:00","17:00"]] } },
    "holidays": { "intervals": [["2026-12-24", "2026-12-27"]] },
    "workable": { "difference": ["office", "holidays"] }
  },
  "availability": "workable",
  "entries": []
}
```

- A TimeSetSpec is exactly one of: `{ weekly, timeZone? }`, `{ intervals }`, `{ union: [ids] }`, `{ intersection: [ids] }`, `{ difference: [id, id] }`, or the strings `"always"` / `"never"` usable wherever an id is.
- `timeZone` defaults to the State's. Interval bounds parse like entry times (`parseTime`); a bare date means its start of day in that zone.
- Problems, all `invalid-spec` except where named: malformed TimeSetSpec, unknown id (`unknown-time-set`), reference cycle among TimeSets (`time-set-cycle`), `availability` naming an unknown id. A broken TimeSet is dropped; a broken `availability` falls back to `always`.
- `formatState` writes `timeSets` and `availability` back in the same form (round trip), omitting them when absent.
- No `exceptions` sugar: `difference` covers it.
- **`until` becomes exclusive**, like Interval ends: `until: '2026-12-26'` is the start of December 26. This replaces step 1's inclusive-date rule (`parseUntil` / `formatUntil` go); a date-only `until` in existing specs needs one day added.

## Scheduler

For each PlannedSlot:

1. `start` = the latest resolved `from` bound, moved to `availability.next(start)`.
2. Fill `effort` (exact time) into `availability.intervals(start, …)` in order; each Interval used becomes one ScheduledSlot `{ planned, start, end }`, the last one cut where the effort runs out.
3. `late`: compare the last ScheduledSlot's `end` with each `until` bound, as today.
4. If the effort does not fit within a search limit, report `no-available-time` (`ids: [entry.id]`) and place nothing for that PlannedSlot.

References (`A.start`, `A.end`) resolve to the first `start` / last `end` of the target's ScheduledSlots, as today. With `availability = always` the result equals today's except that effort is exact (a `1d` across a DST change is 24 h, not a calendar day).

## Effort

- Effort is exact time: `d` = 24 h, `w` = 7 × 24 h. Calendar units (`mo`, `y`) are rejected in effort with `invalid-spec` (load) or `invalid-edit` (request).
- `formatDuration` and the spec layer keep writing days where they do today; only the meaning is exact.

## Planner

- `resize` takes instants instead of an effort: `{ type: 'resize', id, from?, end? }` (at least one). Like `move`, it changes the first PlannedSlot only (as since step 1). `from` moves its start (default: the `start` of its first ScheduledSlot), `end` its end (default: the `end` of its last ScheduledSlot; not the entry's last ScheduledSlot, which may belong to a later PlannedSlot). The Planner snaps both, then sets `effort = availability.measure(from, end)`. Zero measured effort is `non-positive-effort`.
- `move` is unchanged; a start inside unavailable time is not rejected, the Scheduler moves it to the next available instant.
- `before-reference` keeps comparing the requested `from`, as today.
- `dragEdit` in `render/bars.js` sends the snapped instants; it no longer computes effort, and takes the default end from the first PlannedSlot's ScheduledSlots.

## Renderer

Drawing is the renderer's job only; the core exposes TimeSets and ScheduledSlots, never pixels.

- **Shades, not hatches.** Unavailable time, bar gaps and highlights are flat translucent rectangles, one per Interval, so every Interval can be drawn at any zoom. An Interval narrower than 1 px at the current zoom is skipped. The hatch `<pattern>` goes.
- **Unavailable time:** Grid shades the complement of `availability` over the visible range, replacing `_renderIgnoredRegions` and `_isIgnored`.
- **Highlights:** option `highlights: [{ timeSet: id, color, label? }]` shades each named TimeSet; replaces `holidays` and `is_weekend`. Default: none. `label` is shown on hover over any of its Intervals (one label per highlight, replacing the per-date holiday names and reusing `bindHolidayLabels` under a new name). An unknown id draws nothing (a display option, not State).
- **Bars:** a bar still spans the entry's first `start` to last `end`; gaps between its ScheduledSlots are shaded inside the bar. Drag handles unchanged.
- **Progress:** drawn as a fraction of effort. The progress bar ends where that much of the ScheduledSlots' total length is covered, walking the slots in order, so it never ends inside a gap; progress drag maps back the same way (a position inside a gap maps to the end of the slot before it).
- Removed: `options.ignore`, `options.holidays`, `options.is_weekend`, `config.ignored_dates`, `config.ignored_function`, `_renderHolidays`, `_isIgnored`, `_ignoredEpochs`, the hatch pattern, the weekend predicate in `gantt.js`.
- The demo (`index.html`) shows the same examples through `timeSets` / `availability` / `highlights`.

## Core interface

`Core.load({ timeZone, timeSets, availability, entries })`. The renderer reads `core.state.availability` and `core.state.timeSets` directly (read-only), as it reads entries today.

## Testing

- `test/time/time_set.test.js`: algebra laws on small sets, canonical merging, weekly across DST (Europe/Berlin spring and autumn), `'24:00'`, empty days, `always`/`never` identities, `measure`, `next`, ranges far from the epoch (no horizon).
- Spec: round trip, each problem code, cycle, fallback to `always`.
- Scheduler: effort across a weekend gives two ScheduledSlots; start in unavailable time; `no-available-time` for `never`; `always` reproduces today's placement apart from DST.
- Planner: resize measures available time; calendar units rejected.
- Planner: resize of an entry with two PlannedSlots changes only the first one's effort.
- Renderer: `dragEdit` sends instants; progress ↔ x mapping across a gap (pure function, unit-tested). Demo checked in a headless browser.

## Left to the builder

- Internal representation of nodes and the expansion algorithm, as long as `intervals` is canonical and lazy.
- The search limit for `next` / filling effort (suggestion: 10 years from the start).
- Exact helper names beyond those fixed here, within the Terms.
- Whether Grid caches expanded Intervals per view range.
- Shade colours and opacity (CSS variables, theme-aware like today's highlight colour).
