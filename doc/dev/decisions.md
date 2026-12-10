# Decisions

Each entry: the decision, why, and what was rejected. Newest concerns go at the end of their section.

## Time

### Temporal everywhere; `Instant` and `Duration` internally

All times are `Temporal.Instant`, all durations `Temporal.Duration`. Time zones and calendars apply only at the edges (parsing input, formatting labels).

- Why: `Date` arithmetic hides day-based assumptions and time-zone errors; Temporal makes arbitrary scales (centuries to microseconds) and zone handling explicit.
- Rejected: keeping `Date` and replacing day-based math with millisecond math. Fixes precision, keeps the zone and calendar pitfalls.

### Always use `temporal-polyfill`

`src/time/temporal_utils.js` imports `Temporal` from `temporal-polyfill` and re-exports it; no other module imports Temporal directly.

- Why: as of 2026-12, Firefox (139+) and Chromium (144+) ship Temporal natively, but stable Safari, and therefore every iOS browser, does not. One implementation everywhere avoids behaviour differences.
- Rejected: `@js-temporal/polyfill` (the reference polyfill; larger). Native-with-fallback (`globalThis.Temporal ?? polyfill`): two implementations in the field.
- Revisit when stable Safari ships Temporal; the switch is the one import in `src/time/temporal_utils.js`.

### Short duration format alongside ISO 8601

Durations accept `1d`, `2h`, `30min`, … as well as ISO 8601 (`P1D`).

- Why: readable in options and task specs.

### `until` is exclusive; a computed end is exact

`until: '2026-03-06'` is the start of March 6, like every end (Interval ends, ScheduledSlot ends). `start + effort` is stored as computed.

- Why: one rule for all ends; the old rule moved only local midnights, so an `until` at `T00:00`, a `Date` or an `Instant` at midnight was silently shifted by a day, and TimeSet Interval ends could not share it.
- Rejected: inclusive date-only `until` (the previous rule): a special case in `parseUntil` / `formatUntil` and in every `parseBound` / `formatBound` call.
- Migration: add one day to date-only `until` values in existing specs.

## Structure

### Spec layer / core / render / facade split

The spec layer converts readable values; the core (State, Planner, Scheduler) is headless; the renderer draws; the facade `Gantt` wires them and owns options. Details in [architecture.md](architecture.md).

- Why: the original monolithic `index.js` (1400+ lines) mixed pixel and time math, and `Bar` contained scheduling logic, so neither side could change alone. The split lets the core run and be tested without a DOM.
- Why bottom-up, one module at a time: the library stayed working after every step.

### The core receives parsed entries only

The facade runs `parseState` / `parseEntry`; `Core.load` and the Planner take entries made of `Temporal` values and references.

- Why: the core imports only `src/time/`; it must not know the spec format, so the spec can change without touching it.
- Rejected: parsing inside `Core.load` (the core would depend on `src/spec/`, and parse problems would mix with scheduling problems).

### Viewport is the coordinate authority

All time↔pixel conversion goes through Viewport (`dateToX`, `xToDate`). Positions are computed on demand.

- Why: enables zoom, pan, and buffered rendering without a precomputed date list.
- Rejected: the precomputed `grid.dates[]` array, which forced a full regeneration on every view change.

### Grid step ≠ snap

Grid step is the visual rhythm (a line per day); snap is the interaction quantum (drag to hours). Grid step belongs to Chart/Grid; snap belongs to the Planner (`core.snap`), which rounds in `state.timeZone`, so a drag preview and the granted edit agree.

- Why: a Week view that snaps to days must be possible; snapping in the Planner keeps it testable without the DOM.

### Snap rules are an ordered table, calendar-aligned

`src/core/snap.js` holds `{ matches(shape), round(zdt, shape) }` rules; the first match wins. The duration's shape is months, days and time of day. Rules: years → year start; months > 0 → month start; `30d` → month start; `7d` / `1w` → ISO week start (Monday); whole days (including `PT24H`, `PT48H`) → local midnight; sub-day units (hour, minute, second, millisecond) → the nearest wall-clock boundary, chosen in epoch time so the result is idempotent across DST gaps and folds. A compound like `1d 2h` snaps at `2h`; a zero duration returns the instant.

- Why: people mean calendar units (a week starts on Monday), and plain epoch-multiple rounding drifts across DST.
- Why a table: a snap configuration can be offered later without changing the rounding code.
- Rejected: rounding to multiples of the duration from the epoch or the anchor (misaligned weeks and months, DST drift).

### Temporal predicates in Gantt

`isIgnored(instant)`, `isHighlighted(instant)` (and future categories such as `until` markers or phase markers) belong in Gantt.

- Why: Scheduler needs `isIgnored` for durations, Chart needs both for rendering; Gantt is their common owner.
- Status: superseded by time sets: the predicates were replaced by TimeSets (availability and highlights) and shades in the Grid.

### Event handlers live in their components and receive the Chart

E.g. bar drag is handled in Bars, which calls `chart.viewport` and `chart.core`.

- Why: the component tree is the interface.
- Rejected: dedicated context objects passed to handlers.

### The renderer knows the chart, not the facade

`src/render/` components take the `Chart`; the `Chart` takes `{ core, options, config, emit }`. It imports only `src/time/` and `src/core/`. The facade keeps its event emitter private and hands the chart an `emit` callback; it also owns bar refreshes.

- Why: the renderer is testable and reusable without the facade, and host events leave through one callback.
- Bars no longer subscribe to core `change`. The facade calls `chart.refresh(changed)`, except while a `load` or a structural edit is followed by a full render, so bars are not moved twice (and never onto stale rows).
- The `popup` function and its action callbacks now receive the Chart, not the Gantt (public behaviour change).
- Rejected: a `load` flag in the core's `change` payload (leaks a renderer concern into the core).

### Planner writes `planned`, Scheduler writes `scheduled`

Bar reads positions from Viewport and never changes entries. A drag becomes a request to the Planner, the only writer of `planned` and `progress`; the Scheduler is the only writer of `scheduled`.

- Why: keeps edit rules and temporal logic testable without the DOM, and makes every state change traceable to one writer.
- Rejected: Bar or Scheduler mutating entries directly (the previous design).

### Cycles: only members are problems, edits are rejected only when they create one

`State.order()` returns `{ order, cyclic, members, blocked }`. Only true cycle members get the scheduler's `cycle` problem; entries merely blocked by a cycle are scheduled after the members and see their ScheduledSlots. The Planner rejects `cycle` only for members an `add` / `update` would newly create, so a loaded cycle does not block unrelated edits.

- Why: one bad reference should not freeze the chart or hide the entries depending on it.
- Rejected: rejecting every edit while any cycle exists; reporting all unordered entries as cycle members.

### Planner `before-reference` checks `from` references only

A `move` / `resize` that starts before a `from` reference is rejected. Overrunning an `until` is the scheduler's `late` problem; references to unknown entries are skipped.

- Why: an `until` is a latest end the user may knowingly miss, and the chart should show that; a `from` is an earliest start the drag must respect.
- Rejected: rejecting `until` overruns (the drag would feel stuck at `until` bounds).

### Invalid input yields problems, never exceptions

Spec and edit errors are `{ code, message, ids }`: a non-object `StateSpec`, an invalid `timeZone` (falls back to UTC), non-list `entries` and a non-object `display` give `invalid-spec`. Load problems reach the host through the `change` event and the return value of `setState`.

- Why: a host feeding user data should not need try/catch around a chart; one bad entry should not hide the rest.
- Rejected: throwing on invalid specs.

### Load validation lives in the spec layer; `Core.load` trusts its entries

`parseEntry` rejects everything a loaded entry must not carry, including a non-positive `effort` (`invalid-spec`); the entry is skipped. `Core.load` writes the entries it gets without checking them.

- Why: the core takes parsed entries only (see above), so the spec layer is the one place that sees the raw input; checking again in `load` would duplicate the Planner's rules for a path that never receives specs.
- Rejected: running each loaded entry through the Planner (`load` would reject instead of reporting, and a cycle or unknown reference must load to be shown as a problem).

### Malformed edits are rejected as `invalid-edit`

The Planner rejects an edit with an unknown type, a missing field or a wrongly typed value (`from` or `end` not an `Instant`, `progress` not a finite number), a `resize` with an `effort`, and an entry whose PlannedSlot effort has years or months, with `invalid-edit`. The facade parses `from`, `end`, `effort` and `progress` first and reports values that do not parse, and efforts with a calendar unit, as `invalid-spec`; missing values reach the Planner.

- Why: a bad edit from a direct `Core` user must neither throw nor store a value the Scheduler cannot use. `invalid-spec` names input the spec layer could not read; `invalid-edit` names an edit object of the wrong shape.
- Rejected: reusing `invalid-spec` in the core (the core knows no specs); throwing on unknown edit types.

### Resize is by instants and measures available time

A `resize` carries `from?` and `end?` (Instants), never an effort. The Planner snaps both (in `state.timeZone`) and sets `planned[0].effort` to `availability.measure(from, end)`; later PlannedSlots are untouched. A missing instant defaults to the first start / last end of the ScheduledSlots of `planned[0]` (`plannedSpan`); with none scheduled, a resize needing the default is `invalid-edit`. Zero measured time is `non-positive-effort`.

- Why: effort is available time, so a drag to an instant must count only available time; dropping on a weekend ends at the last available instant before it.
- Rejected: converting drag instants to an effort in the render layer (it cannot know the availability); wall-clock `durationBetween` (counts unavailable time).

### `durationBetween` counts forward

It uses `start.until(end, { largestUnit: 'day' })`, not `end.since(start)`.

- Why: `since` counts back from the end and is off by an hour across a DST change, which breaks the round trip with `addDuration`.

### `formatDuration` balances to days at most

No `relativeTo`: months and years are never derived from the current date.

- Why: popup text is deterministic and does not change with today's date.

### One `bounds` option replaces view-mode padding

`bounds: { min, max }` accepts absolute dates or offsets relative to the task extent (`'-2d'`, `'+5d'`); `null` means unlimited.

- Rejected: separate `padding` (per view mode) and `bounds` (viewport) options describing the same thing.

### TimeSet is a lazy tree

A `TimeSet` is an immutable tree of weekly patterns, interval lists and union / intersection / difference nodes; `intervals(from, to)`, `contains`, `measure` and `take` walk it for the requested range only.

- Why: weekly patterns recur forever and a chart shows any range; nothing is generated that is not asked for.
- Rejected: materialized interval lists with a horizon (a silent end of the world, and wasted work); RRULE (a large format for rules this does not need).

### Availability is one State-wide named reference

`availability` in the StateSpec is a ref (id, `always`, `never` or inline spec) into `timeSets`; the Scheduler places every effort into it.

- Why: one rule for the whole chart is the smallest thing that covers weekends and office hours.
- Rejected: an inline Scheduler option (not part of the State, so `getState` would lose it); a reference per entry (no use case yet); contexts (dropped from the roadmap, see future.md; would supersede this).

### Operands of a TimeSetSpec are refs: an id, `always`, `never` or an inline spec

`{ union: ['office', { intervals: [...] }] }` is valid, and `availability` takes the same ref. `formatTimeSets` writes an operand by id when it is a named TimeSet (found by identity) and inline otherwise. `always` and `never` are reserved and cannot name a TimeSet.

- Why: a TimeSet built in code (`office.union(TimeSet.of(...))`) has unnamed operands that must still export; refs make the format total.
- The members of a cycle are dropped with one shared `time-set-cycle` problem. A TimeSet using a dropped one (broken or in a cycle) that is not itself a member is dropped with its own `unknown-time-set` problem.
- Rejected: ids only (an unnamed operand could not be exported); auto-naming unnamed operands (invents ids the user never wrote).

### `take(start, amount, limit)` replaces the design's `next(instant)`

The Scheduler asks `availability.take(start, effort, limit)` and gets the Intervals that hold the effort, or `null` when the effort does not fit before `limit`.

- Why: the Scheduler needs the Intervals (one ScheduledSlot each), not only the next instant. `null` at the limit makes a sparse or empty availability terminate with `no-available-time`.
- Rejected: `next(instant)` plus a caller loop over `intervals` (the loop, its chunking and its termination would live in the Scheduler instead of next to the TimeSet's evaluation).

### Known gap: an `intervals` TimeSet's own `timeZone` is not exported

`TimeSet.of` keeps instants only, so `formatTimeSets` writes `intervals` in the State's time zone. A spec that gave an `intervals` TimeSet another `timeZone` round trips to the same instants with different text. `weekly` keeps its zone because the zone is part of its meaning.

### Effort is exact time in available time

`'5d'` is 120 hours of available time, not five calendar days; an effort crossing a gap resumes after it.

- Why: one meaning for every unit; available time comes from availability, not from a unit.
- Rejected: calendar days (five days would mean different work depending on the weekends crossed). A working-day unit (`wd`) is deferred.

### Progress is a fraction of effort

`progress` (0-100) is a share of the effort, so a bar crossing gaps fills by worked time, not by pixels.

- Rejected: a share of the bar's span (it would count gaps as work).

### A highlight's `label` belongs to the highlight

`label` is a field of a `highlights` entry.

- Why: it names what the highlighted time is (`'Holiday'`).
- Rejected: per-date names in a TimeSet (display text in the time arithmetic).

## Scrolling and rendering

### Sized SVG with native scrolling

The floored earliest task start sits at `svgCenterPx`. The SVG width is set by `Viewport#fitRange` on render: at least 10 000 px per side, more when the extent, now or the bounds need it, plus one container width of margin (1000 px where there is no layout), so the chart scrolls as far as its content reaches. A `change` whose extent leaves the range minus margin re-renders, keeping the scrolled-to date. The browser's native `overflow: auto` scrolling is untouched.

- Why: native scroll gives momentum, scrollbars and accessibility for free; growing the SVG during a scroll caused content jumps; a fixed range cut off charts far from the anchor.
- Rejected: `viewBox` manipulation with wheel interception (reimplements scrolling). Extending the SVG when nearing an edge (jumps, unbounded DOM). An endless axis (a non-goal of the refinement step; with zooming, a later renderer step).
- Known limit: the range is sized per render, not endless; scrolling past the margin around the extent, now and the bounds is not possible.

### Buffered grid elements

Only grid elements that scale with timeline length (ticks, labels, shades) are buffer-managed. Viewport owns the policy (buffer range, margin, threshold), Chart orchestrates on scroll, Grid creates and removes elements on command. Elements are positioned absolutely via `dateToX`.

- Why: fixed memory regardless of zoom level and time range.
- Not buffered: background, rows, bars, arrows, now line; their count does not grow with the time range.
- Rejected: full DOM rendering of the whole range (memory grew with zoom-in).

### Shades instead of hatches

Unavailable time and highlights are filled rects spanning the full grid body below the header; a rect narrower than 1 px is skipped. Bar gaps use the same rects. Unavailable time is computed at the render edge as `TimeSet.always.difference(availability)`; no unavailability set is stored (the Terms name availability only).

- Shades are tracked with their (clipped) start and end and pruned only when wholly outside the kept range; shades of one kind are merged so renders do not stack.
- One label element per highlight option.
- Why: a fill reads at every zoom level; hatch patterns alias and need a pattern per color.
- Rejected: SVG hatch patterns.

## Roadmap: entries, time sets and contexts

The direction is agreed; each step is decided in its own design. Built in four steps, each designed separately:

1. Done: restructure into spec layer, State, Planner, Scheduler and renderer with planned/scheduled as the interfaces; scheduler trivial. Design: [specs/2026-12-04-core-split-design.md](archive/specs/2026-12-04-core-split-design.md).
2. Done: time sets; renderer highlights move onto them. Design: [specs/2026-12-05-time-sets-design.md](archive/specs/2026-12-05-time-sets-design.md).
3. Done: references and constraint propagation. Design: [specs/2026-12-05-propagation-design.md](archive/specs/2026-12-05-propagation-design.md). The step 2 design's non-goal "the Scheduler placing only the remaining effort after progress (step 3)" moved to step 4, then to the refinement step (see "Only remaining effort is placed from now on").
4. Dropped from the roadmap (user, 2026-12-08): contexts with capacity, and placement. The chart is usable as it is; the missing features should come from using it, so a refinement step came first. The idea is kept in [future.md](future.md).
5. Done: refinement: now, remaining effort, sequential PlannedSlots, labelled marks, interactive dragging, scroll range, DOM tests, demo. Design: [specs/2026-12-06-refinement-design.md](archive/specs/2026-12-06-refinement-design.md). The Terms of steps 1–3 hold.
6. Done (project 1 of the range model): limits and windows. Design: [specs/2026-12-06-windows-design.md](archive/specs/2026-12-06-windows-design.md). Projects 2 (editing and visuals) and 3 (preferences and policies) follow.
7. Done (project 2 of the range model): editing and visuals, in two plans: drag feel, then slack, gaps and arrows. Design: [specs/2026-12-06-editing-and-visuals-design.md](archive/specs/2026-12-06-editing-and-visuals-design.md), amended by [specs/2026-12-07-drag-stops-design.md](archive/specs/2026-12-07-drag-stops-design.md).
8. Done (project 3): editing limits in the chart. Design: [specs/2026-12-08-limit-editing-design.md](archive/specs/2026-12-08-limit-editing-design.md), plan [plans/2026-12-08-limit-editing.md](archive/plans/2026-12-08-limit-editing.md). In a limit mode, drags write limits instead of a placement (a milestone's time, a task's start and end times), offset handles change offsets and terminals create, rewire and delete dependencies. Then project 4: reordering by dragging into another row, rewiring the dependencies of a dropped entry, together with a `dropped` status. Also wanted: `resizeKeeps` (doc/dev/issues.md).
    - Dropped (user, 2026-12-08): `prefer` beyond placement (not needed); a modifier that flips `move_writes` between placement and gap (gaps are changed with their handles). Skipped: push-to-now (user, 2026-12-07; now stays a mark, see "Now is not a limit yet").
    - `status`: open and done are progress 0 and 100; no field. `dropped` waits for project 4, since dropping an entry needs its dependencies rewired.
    - Moved to future.md: `minPiece`. Conflict policies: the `conflicts` option (`resolve` / `flag`, project 3, "Conflict policy flag").

- **Temporal only inside.** Readable values (`'2d'`, date-only) are converted by the spec layer, in both directions; engines never see strings.
- **Entries with PlannedSlots and ScheduledSlots, split by writer.** An entry is one chart row. `planned` (user via Planner only): PlannedSlots with effort, `from` / `until`, constraints, preferences. `scheduled` (Scheduler only): ScheduledSlots (`start`, `end`), each pointing to its PlannedSlot. The renderer reads `scheduled` and turns drags into `planned` edits. An entry crossing unavailable time gets several ScheduledSlots; the renderer draws the gaps.
- **Spec** is the readable, JSON-safe form (`StateSpec`, `EntrySpec`) and mirrors the State; the spec layer converts it. No Frappe input format.
- **State** is everything the core knows (entries, `timeZone`, later contexts and time sets). Rejected: "Model" (it describes, it does not model; the rules are in Planner and Scheduler), `SpecState` (the spec is the State's readable snapshot, not its source), `Plan` / `Schedule` (clash with `planned` / `scheduled`).
- **`timeZone` is State-wide** (default UTC); _calendar_ means only Temporal's calendar system, never availability.
- **Progress is a recorded fact**, neither planned nor scheduled. The Scheduler places only the remaining effort, from now on (see Propagation).
- **`kind`**: `task`, `group` (spans its children via references, uses no capacity), `milestone`. Explicit, not inferred from zero effort.
- **Arrows come from references** in `from` / `until` (`'A.end'` in the spec); arrows are derived from them.
- **Time set**: a set of intervals, possibly recurring, in a time zone; `contains(t)`, `intervals(from, to)`, union / intersection / difference. Replaces per-day predicates (`isIgnored`, `isHighlighted`) at any resolution. Highlights are named time sets with a display role only.
- **Context**: `{ id, name, availability: TimeSet = always, capacity = ∞ }`. A project, a person and a room are all contexts; a task lists several (`contexts: [ids]`). Only finite capacity competes for time. Allowed time for a task = its window ∩ the availability of its contexts. The renderer may group rows by context or shade a context's unavailable time.
- **Scheduler pipeline:** exact propagation (earliest / latest, slack, conflicts, critical path) → swappable policy (order choices) → fixed placement (fills effort into free capacity).
- **Planner** is the only writer of `planned`, as Scheduler is of `scheduled`: drags and API edits are requests it grants or rejects with a reason. A drag that contradicts a reference (B before A's end when B starts after A) is rejected.
- Dependents follow a later predecessor and move back with it when it moves earlier, down to their own fixed `from` and no further. Options for Planner and Scheduler policies may come later.
- Deferred: `offset: 'auto'` between references (produced inconsistent results); capacity varying over time; nested contexts; Mermaid-like sections in the renderer.
- Rejected: one generic "timeslot" entity for tasks and availability (supply and demand share the interval shape, not their fields; they meet in time sets and in fixed appointments). Calling contexts "tracks" or "resources" (a project is not a resource; a person is not a track).
- Supersedes the three-layer task model (`constraints` / `overrides` / `state` with `pinned`).

## Tooling

### ESLint and Prettier run separately

`pnpm lint` runs ESLint with its recommended rules only; `pnpm prettier` formats. There is no ESLint–Prettier integration.

- Why: the recommended rules contain no formatting rules, so the two tools cannot conflict.
- Rejected: `eslint-plugin-prettier` (reports formatting as lint errors, slow) and `eslint-config-prettier` (only needed to switch off stylistic rules we do not enable).

### Dependency versions at least two weeks old

Upgrades pick the newest release that is at least two weeks old.

- Why: gives the ecosystem time to catch broken or compromised releases.
- Enforced by Dependabot (`.github/dependabot.yml`): monthly, `cooldown: default-days: 14`. Minor and patch updates of dev dependencies and of GitHub Actions each come as one grouped pull request; majors and runtime dependencies come separately. Security updates ignore the cooldown.
- The CI workflow pins pnpm via `pnpm/action-setup`, not `packageManager` in `package.json`: with a pinned version, pnpm 12 writes `pnpm-lock.yaml` as two YAML documents, which GitHub's dependency graph cannot read (no Dependabot alerts or security updates).
- Security updates are merged as soon as CI passes, without the two-week wait: the repository is public.
- Dependabot commits use `commit-message: prefix: chore`, so its pull request titles follow the project's commit format.
- Rejected: Renovate (needs a GitHub App).

### Dependabot pull requests merge automatically when CI passes, within limits

`.github/workflows/dependabot-automerge.yml` enables squash auto-merge for minor and patch updates, except `temporal-polyfill`. Majors and `temporal-polyfill` stay manual. A ruleset requires the CI `check` job before merging into `master`; repository admins bypass it, so direct pushes still work. A second ruleset forbids force-pushes to and deletion of `master` for everyone.

- Why: dev tools and actions fail loudly in CI; `temporal-polyfill` ships to users and is only covered by parsing tests; majors often need code changes.
- Known gap: security updates are not detected as such (`fetch-metadata`'s `alert-lookup` needs a personal access token). A security fix that is a major or touches `temporal-polyfill` waits for a manual merge; the Dependabot alert still notifies.
- Known gap: merges done with the workflow's token do not trigger the `push` CI run on `master`; the pull request's CI run covers the same commit content.
- Rejected: auto-merging everything (no tests for rendering or scheduling yet). A personal access token for `alert-lookup` (a long-lived secret for a small gain). pnpm's `minimumReleaseAge` (only needed if Dependabot falls short).

### Name: Schedia, in a new repository

The library is called Schedia (package `schedia`), from Greek σχεδία, a raft (see the README). It moves to a new GitHub repository `schedia`; the fork of Frappe Gantt is retired.

- Why: the raft is "made off-hand", and the word family moved from "improvised" to "plan" (modern σχέδιο), which matches a planner whose entries move freely within their slack. Sounds like "schedule". Free on npm (2026-12-10).
- Why a new repository: the fork had nothing worth keeping on GitHub (no stars, issues off, no releases, one merged Dependabot PR), so a push into a new repository is quicker than asking GitHub support to detach the fork.
- Rejected names: tempogatchi (chosen ad hoc, never liked), Gantium, descriptive compounds (`temporal-gantt`, `tempogantt`), Kairos compounds (Kairogram, Kairoplan, Kairogantt), Temporium, and Schedio (taken on npm).
- Rejected: GitHub's "detach fork" (keeps the URL and history, but waits on support and keeps nothing else of value).

## Testing

### Vitest, run in CI

Unit tests live in `test/` and run with Vitest. GitHub Actions runs lint, format check, tests and build on pushes to `master` and on pull requests. Action versions are pinned to exact tags.

- Why: Vitest reuses the Vite toolchain and runs the ES modules in `src/` without extra config.
- Rejected: `node:test` (needs a resolve hook for the extensionless imports in `src/`). Jest (separate transform setup for ES modules).

### happy-dom for DOM tests

Renderer tests are files named `*.dom.test.js` that opt into happy-dom with `// @vitest-environment happy-dom`; the rest of the suite runs in Node. `test/render/dom.js` stubs what happy-dom lacks (`getBBox` measures text as a fixed-width run, no layout).

- Why: the marks, the now line, the popup and the drag preview are DOM behaviour that pure-function tests did not cover; happy-dom is light and fast.
- Rejected: jsdom (heavier, slower, no SVG advantage here); Vitest browser mode (a real browser in CI for what stubs cover).
- Limit: no layout, so tests of what fits a bar or a line stub widths; real layout is checked in the demo.

### Tests first in the core, eyes and probes for drawing (user, 2026-12-07)

Core code (Scheduler, Planner, gap and placement arithmetic) is written test first. Render and input code is checked in the real demo with `pnpm look`: screenshots that are looked at, layout checks over every chart (handles that overlap, arrows that run through their bars, gap bars off their edge, console errors) and drag probes (an element that moves against the pointer, or far faster than it). Behaviour the user has accepted in the browser is then pinned by scenario tests on the demo's specs, as one grouped step.

- Why: in plan 2, test-first DOM and path tests took most of the time and tokens. They asserted what the implementer expected (a path string, an x) and missed what a person saw at once: arrows entering a bar from inside, a gap handle moving against the drag, overlapping handles.
- Rejected: test first everywhere (the cost above); Vitest browser mode (still asserts expectations rather than what is seen); no render tests at all (accepted behaviour could regress unnoticed).

## Styling

### Plain CSS with custom properties

Styles are hand-written CSS; users customize colors through `--g-*` custom properties.

- Why: a library cannot assume its users run a CSS framework, and its markup is generated in JavaScript, where utility classes would mix styling into structure code.
- Rejected: Tailwind (built for styling one's own app markup; would force a build step on users or ship generated CSS anyway).

### Themes as `light-dark()` tokens

Each themed color is one `light-dark(light, dark)` token in `theme.css`. The chart inherits the page's `color-scheme`; `.dark` / `.light` on the wrapper force one.

- Why: one definition per color, no parallel `-dark` variables, and the chart follows the host page without extra code.
- Rejected: separate light and dark files overriding each other (they drifted: dark overrode the light progress color, and used Sass `lighten()` in plain CSS).
- Rejected for now: CSS system colors (`Canvas`, `CanvasText`, `AccentColor`, …) as defaults. Browsers always define them, so there is no "only if the OS provides one" fallback, and the chart's look would vary across OS and browser. Candidates for future themes and for `@media (forced-colors: active)` fixes.

### Browser target: Chrome/Edge 123, Firefox 120, Safari 17.5

Set as `build.cssTarget` in `vite.config.js`.

- Why: the lowest versions with native `light-dark()` and CSS nesting, so the build ships both unchanged. Older targets made Lightning CSS rewrite `light-dark()` into a fallback that breaks unless `color-scheme` is set by our own selectors.
- Rejected: postcss-nesting (unneeded at this target).

### No cascade layer

The library's CSS is not wrapped in `@layer`.

- Why: unlayered host styles beat layered ones regardless of specificity, so a host page's reset (e.g. Bootstrap's `button`/`select` rules) would restyle the chart's controls. Customization goes through the `--g-*` custom properties instead.
- Rejected: `@layer schedia` (easy overrides, but host resets win).

## Propagation

### The side decides: `from` is the earliest start, `until` the latest end

- Status: superseded by edge limits (`start` / `end` with `earliest` / `latest`); see "Edges and sides name the limits".

Every bound in `from` bounds the start from below, every bound in `until` the end from above, whether it is a fixed time or a reference. A task with a `from` is placed as early as possible, a task with only an `until` as late as possible; a group spans exactly its bounds.

- Why: one rule for fixed times and references; an entry with references on both sides still has one position.
- Rejected: the bound's type decides (a reference positions, a fixed time only bounds; the earlier notes): an entry with references on both sides gets two positions.

### Offsets are elapsed time

- Status: superseded by gaps (see "Gaps instead of offsets"); a gap without `in` is still elapsed time.

`'A.end + 2d'` is 48 h after A's end, also across a weekend. Offsets are added with `addNanoseconds(instant, durationNanoseconds(offset))`. An offset in months or years is `invalid-spec` in the spec and `non-exact-offset` (bound unusable) for one built in code.

- Why: exact and independent of any availability; a reference has no single availability to count in (the target's, the dependent's, later their contexts').
- Rejected: offsets in available time (`wd`; deferred until contexts say whose availability counts); `Instant.add` with calendar days (zone-dependent).

### Entry ids are restricted; blanks around the offset sign are required

- Status: the id restriction stands; the offset syntax is superseded by anchor strings (`'1d after design.end'`).

Ids match `/^[A-Za-z0-9_-]+$/`; a reference is `<id>[.start|.end][ (+|-) <duration>]`. `A-2d` is the id `A-2d`, `A - 2d` an offset.

- Why: ids without blanks or dots make the split unambiguous while keeping hyphenated slugs and UUIDs valid. The demo's `'Task 0'` ids became `task-0`.
- Rejected: free-form ids with quoting in references (a grammar nobody writes by hand); signs without blanks (`A-2d` would be ambiguous with hyphenated ids); object-only references in the spec (unreadable).

### Three phases; no phase feeds an earlier one

- Status: superseded by windows and placement ("Window passes", "Placement inside the window"); the propagator functions moved to `windows.js` and `limits.js`.

The Scheduler runs a forward pass (earliest start, own latest end, a first placement), a backward pass (latest end from dependents, latest start) and a final placement, each once over the reference order. The rules are functions in `core/propagators.js`. An `until` reference to an entry placed as late as possible resolves, in the forward pass, against its position from its own `until` only.

- Why: exact for an acyclic reference graph without capacity, with one new TimeSet query (`takeBefore`). A fixpoint loop (approach C) can later call the same propagators from a worklist once cyclic rules (equality) exist.
- A dependent's `until` reference bounds the dependent, never its target: the target keeps its position and the dependent gets negative slack. Keeps propagation one-directional, so `until` creates no cycle of computation.
- `latestEnd` and `slack` are written on the entry objects next to `scheduled`, as read-only Scheduler output; they never reach the spec.
- Rejected: a Simple Temporal Network with shortest paths (needs fixed edge lengths; effort through availability has none); bound tightening to a fixpoint now (needed only for cycles, and then needs a guard); repeating the passes until nothing changes (no termination bound).

### Termination is by construction

Every loop in `schedule()` runs over a finite list (entries in reference order, PlannedSlots) or is bounded by `SEARCH_LIMIT_YEARS` (`take`, `takeBefore`); there is no recursion over references. Cycles are detected (Kahn's order) and reported, never followed. A seeded randomized test (`test/core/termination.slow.test.js`) builds many States with random kinds, offsets, cycles, unknown ids and sparse or `never` availabilities and asserts that `schedule()` returns.

- Why: a host feeding user data must never hang the page.
- Rejected: approach C, bound tightening in a loop until nothing changes; deferred until cyclic rules are allowed, and then it needs a guard against tightening forever.

### A group passes its dependents' limits through to its children

- Status: superseded; a group is a lock on edges of other entries and has no rule of its own.

A group passes on to the targets of its `until` references (minus their offsets) the earliest of its fixed `until` bounds and its dependents' limits, so a dependent's limit on group P reaches C. It does not pass its resolved `until` references, and its `from` references impose nothing. A group's slack is `null`.

- Why: a group follows its children; its resolved `until` references are the children's own ends, and passing them back would make every child critical.
- Rejected: giving groups their own slack (derived from children, it would repeat theirs); passing every `until` bound (every child critical).

### A `.start` reference imposes no latest end on a group

- Status: superseded with the three phases.

A dependent's `from: P.start` limits a task's or milestone's first PlannedSlot (it must start by then), but not a group's: a group's latest end is passed to its children, and a limit on its start says nothing about its end.

- Why: applying the step 3 rule literally (end of `take(t, 0)`, i.e. `t`) to a group would make every child end by the dependent's latest start.
- Rejected: passing the limit to the group's `from` targets (step 3: a group's `from` references impose no limit).

### The Scheduler's final placement re-resolves a group's `until`

- Status: superseded; placement resolves a group's limits against scheduled edges ("Placement inside the window").

Phase 3 places a group between its re-resolved `from` and `until` bounds, so it follows a child that the final placement moved earlier. Tasks and milestones with `from` keep the `until` resolved in phase 1 for `late`, as the spec rules.

- Rejected: the phase-1 own latest end for groups too (the group would end after its moved child).

### Bound problems come from phase 1

- Status: superseded; anchor problems come from `anchorProblems` in `scheduler.js`, placement problems from placement.

Bound problems (`unknown-ref`, `non-exact-offset`) come from phase 1, where each bound resolves once; placement problems (`missing-bound`, `late`, ...) from phase 3 only. A reference offset in months or years (built in code; the spec rejects it) makes its bound unusable. An entry that is not placed gets `latestEnd` and `slack` `null`.

- Why: phase 3 does not re-resolve the `until` bounds of tasks and milestones; reporting bound problems there would lose theirs.
- Rejected: reporting in phase 3 (loses the `until` bound problems of tasks and milestones); reporting in both phases (duplicates).

### No fallback to placement as late as possible when `from` is unusable

- Status: superseded; the placing side follows the limits present (`missing-limit` when none).

An entry with `from` bounds of which none resolves (unknown, cyclic, non-exact offset) gets `missing-bound` and is not placed; the same for `until` on an entry without `from`.

- Why: placing a `from`-anchored entry as late as possible would silently change what the user asked for; a missing bar with a problem is honest.
- Rejected: falling back to the other side's bounds.

### A limit that moves with its target does not limit it

- Status: superseded by conflict cycles and policy A ("Conflict policy A"), the cleaner model rejected here.

D with `from: A.end`, `until: A.end + 2d` and 3d of effort can never meet its `until`, whatever A does: the limit D would pass back to A moves with A's end. Passing it on anyway marked A late "for D", with a hover text suggesting to move A earlier, which cannot help. So each limit carries the entries it moves with (those its `until` references and, transitively, the entries they follow through `from` references), and phase 2 imposes no limit on an entry it moves with. The miss stays D's own `late` problem. A limit passed along a chain still reaches entries in between that do not move it (C in A → C → D).

Rejected: difference constraints over all bounds (a simple temporal network), which would find such contradictions as negative cycles and blame them exactly. It is the cleaner model, but belongs to the arbitration policies step, which revisits how bounds interact.

### Only remaining effort is placed from now on

- Status: superseded by "Now is not a limit yet": nothing moves to now; remaining effort before now is flagged as overdue effort.

`progress` splits an entry's effort into done effort, consumed in PlannedSlot order, and remaining effort; the Scheduler places the remaining effort no earlier than now (`State#now`, the clock when `null`). This replaces the step 3 decision to leave it to step 4.

- Ruling: a done part and the remaining effort that touch merge into one ScheduledSlot, as one `take` would give; a gap between them is an ordinary gap.
- The sequential rule is its own decision below; the effort split is `effortSplit` in `progress.js`.
- Why: the chart should say what is left to do and whether it still fits; the refinement step brings now forward without step 4's preferences.
- Rejected: placing done and remaining effort without a now (progress would change nothing about the plan, and a half-done task from last week would never be late); placing each remaining effort without `from` at now on its own (PlannedSlots of one entry would overlap); keeping the done part as its own ScheduledSlot when it touches the remaining effort (no visible difference, and it would change every started bar).

### Planner moves by kind

`move` rewrites the fixed `from` of an entry with `from`. An entry without `from` is moved through a fixed `until` at the new start plus its current elapsed scheduled span (start to end of `planned[0]`'s ScheduledSlots), added if none exists; a milestone without `from` gets its fixed `until` at the new instant. Milestones cannot be resized; groups can be neither moved nor resized (`invalid-edit`). `before-reference` compares with the resolved reference including its offset and names it so (`B cannot start before A.end + 1d`).

`resize` changes `planned[0]`'s effort by the available time each dragged edge travels from its scheduled position (negative when it shrinks the bar); without a scheduled span, the effort is the available time between the given edges. An entry without `from` stays without `from`: a new end becomes its fixed `until` (at the snapped end); a new start alone changes only the effort, the `until` stays.

- Why: an entry placed as late as possible is positioned by its `until`, so that is what a drag must change; keeping the elapsed span makes the bar land where it was dropped. In a resize, the dragged edge moves and the other stays. A group follows its children. Measuring the travel, not the span, keeps the gap between a started task's done part and now out of its effort.
- Ruling: progress stays a percentage, so a resize rescales the done effort with the total: at 50 %, one more day of effort adds half a day of done and half a day of remaining effort, and the right edge of a started task moves by the remaining share of the drag.
- Rejected: measuring the span from start to end (counted the gap before now as effort); keeping the done effort fixed by rewriting progress (progress is a value set by hand, spec section 1).

### Milestones are rotated rects, groups thin bars with caps

A milestone's bar is a square `rect` of side `height / √2`, centred on its instant and rotated 45° in CSS (`transform-box: fill-box`), so its diagonal is the bar height. A group is a `rect` at 30 % of the bar height (`.group-bar`) with triangular end caps, without progress or handles.

Arrows, the overdue shade and the label after the bar use the diamond's box (half diagonal `height / 2` from the instant, `shapeBox` in `bar.js`), not the square's; an arrow from a milestone starts at its bottom tip.

- Why: both stay one `rect`, so Bar's position updates and drag preview keep working unchanged.

### Overdue time is shaded in the bar, not marked with `!`

- Status: renamed; the mark is called late ("Overdue renamed late") and starts at the earlier of the window's latest end and the missed own limit ("The late mark").

A bar that ends after its `latestEnd` is shaded from `latestEnd` to its end, with a line at `latestEnd`; a milestone gets the band up to its instant. While dragging, the line stays and the shade follows the bar's end.

- Why: the shade shows where the entry should end and how far to shorten or move it; a `!` only said that it was late.
- Rejected: the `!` marker after the bar (step 3); shading from the earliest missed own `until` (misses lateness caused by a dependent's limit, which `latestEnd` includes).

### Preview lives in the core

`Core#preview(edit)` clamps the edit with `Planner#clamp`, applies it to `State#copy()` (shallow entries) with a Planner that has the same snap and `move_writes`, schedules the copy and returns `{ granted: true, edit, entries, refusal }`, or `{ granted: false, rejection, refusal }`; it changes nothing and emits no event. `entries` maps each entry the Scheduler reports as changed (on a shallow copy: those differing from the real State, and a `gap` edit's entry) to its new `planned`, `scheduled`, `window` and `missedLatest`. `refusal` is `{ cause } | null` (see "The preview's refusal"). The copy is scheduled at `Core#now()`, the now of the real State's last schedule run, so with now following the clock, entries do not differ just because time passed. `Bars` draws the result; the drag sends the accepted edit once on release.

- Why: the Planner and the Scheduler stay the only places for edit and scheduling rules; the host sees one edit per drag, and what is drawn is what the request will grant.
- `Planner#clamp` returns `{ edit }`: it snaps the instants and keeps a resize one snap step long, and stops nothing. Why: where a drag stops is the Scheduler's answer, found by stepping (see "Drag stops come from the Scheduler"); an unsnapped edit would be rejected again on release.
- Rejected: real edits while dragging (a burst of `change` events and intermediate edits, and cancelling needs an undo); clamping and moving dependents in the renderer (copies Planner and Scheduler rules into it, against the layering); shifting the bar geometrically and previewing only dependents (the bar would not stop where the Scheduler stops it).

### A drag draws the preview and stops at the first refused step

While dragging, `Bars` draws only what `core.preview` returns for the accepted step: the dragged bar, every entry in `entries` with its marks (so dependents and new lateness show), and, while a refusal stands, the cause line and label. Lateness is allowed only as it already was: a step that makes a new edge late or creates a conflict is refused (see "Drag stops come from the Scheduler"). A progress drag uses the same machinery without stepping (type `progress`, no drag threshold), with the progress read along the real ScheduledSlots. A drag whose position, or edit, equals the start sends nothing; the start is read like the pointer (the snapped instant or rounded progress at the bar's edge), so a bar off the snap steps dragged out and back sends nothing too.

- A drag never emits the host `reject` event: a refused or rejected step shows its cause instead, and release requests only the accepted edit. Rejected: sending the refused edit to report it (it would apply a refused step or report a rejection the drag never showed as one).
- Why: the bar never jumps on release, because what is drawn is what the request will grant; one code path for move, resize and progress.
- Ruling: the cause line sits at the refusal's `cause.instant`, while the dragged bar sits at the accepted step.
- Rejected: showing a verdict and snapping the bar back (a jump back, the problem to solve).

### now is on the State, not in the spec

`State#now` is an `Instant` or `null` (the clock at each `schedule` run). `Core#setNow(instant | null)` sets it and reschedules like an edit; `Core#now()` is `state.now`, else `State#scheduledAt`, else the clock. The facade option `now` (an Instant or a time string in the State's time zone) calls `setNow` before the first load and in `updateOptions`; `now: null` means the clock. `State#scheduledAt` is the now of the last schedule run.

- Why: now is not user data; it is a view of the plan at a moment, so `getState` and the StateSpec stay free of it, and tests set it without touching the clock. One now serves scheduling, the preview, the now line and `scrollToNow`: with the clock, a re-render without a schedule run (view mode change, resize) keeps the now of the last run, so the now line stays where the remaining effort starts.
- Rejected: a field in the StateSpec (it would be saved and reloaded as if it were part of the plan); reading the clock inside the Scheduler (tests could not pin it); rescheduling on a timer (non-goal: nothing changes as time passes until an edit, a load or `setNow`).

### Problem code `invalid-option`

A facade option `now` that does not parse gives the load problem `invalid-option` and the chart uses the clock. `updateOptions({ now })` applies the value, with the same problem when it does not parse.

- Why: an option is not a spec, but an invalid one should be reported like invalid input, not thrown or silently ignored.
- Rejected: throwing (invalid input yields problems, never exceptions).

### An entry's PlannedSlots are placed one after another

With `from`, a PlannedSlot starts no earlier than the previous one ends. Without `from`, the remaining efforts are placed backwards from the latest end, last to first, each ending by the next one's latest start; those starting before now or the previous PlannedSlot's end then move forward to start there, so the PlannedSlots stay in order and do not overlap. Each is `late` against its own `until` bounds.

For slack, a PlannedSlot with `from` starts no earlier than the previous one's end, and the remaining effort of a PlannedSlot without `from` no earlier than now and the end of the previous remaining effort placed from its own earliest start (the earliest the chain allows, not where it is placed).

- Why: PlannedSlots of one entry are the same work in parts; overlapping parts made an entry without `from` overlap itself.
- Rejected: placing each PlannedSlot on its own (the old overlap).
- Known gap: an entry that mixes PlannedSlots with and without `from` is unsupported; they form two independent chains, which may overlap.

### Marks are labelled; hover text says what to do

The slack line carries `+2d slack` and ends in a tick at `latestEnd`; the overdue shade carries `1d late`; the line at `latestEnd` reaches above the bar and names what sets it (`until Thu`, `for C`), recorded per entry by the Scheduler as `latestEndSetBy`. A label that does not fit is left out (the slack label is removed, the overdue label is hidden with `display: none` and reappears once a drag widens the shade enough), and the hover text, one sentence per mark, still says it.

- Why: the marks needed explaining; naming the cause (the immediate one, a group's limit names the group) says what to change.
- Rejected: reserving space for a label and flagging the entry when it does not fit (changes the layout by label length); hover-only cards (hidden until hovered, no overview of a chart).
- Ruling: the overdue label uses `display: none` because its width is measured again on every drag step and its element is kept; the slack label is only drawn on a render, so removing it is enough.

### Labels name entries; a link points to the cause

Labels and hover texts named bounds as a spec writes them (`A.end + 2d`), but ids are not visible in the chart. They now use entry names (`until end of Draft + 2d`, `for Review`); problem messages and `limit.description` keep the spec form for API users, and the Planner's limit carries its `bound` so the renderer can name it. Hovering an overdue mark, and dragging against a reference limit, draws a dashed link to the edge that sets the limit and outlines that bar, so the cause is found without reading.

Rejected: only names (still a search in a large chart), only the link (no text to read in a screenshot), `Name.end` (names contain spaces and brackets).

### The demo uses only the public API

`index.html` builds its dates relative to the current local day, so now is meaningful, and imports only what the public API exports.

- Why: it doubles as a check that the public API suffices; relative dates keep its progress and overdue marks meaningful on any day.
- Rejected: fixed dates (the demo would age into a chart of the past).

### Window passes: sweeps, horizon, carried causes

`computeWindows` (`core/windows.js`) runs the earliest pass as one sweep in anchor order (`state.order()` respects every anchor, so each earliest is final when reached) and the latest pass as Bellman-Ford sweeps in reverse anchor order. Every latest starts at the horizon; a latest is recomputed from all its rules (own limits in list order, then effort or PlannedSlot sequence, then other edges' `earliest` anchors) and changes only when strictly lower, so a tie keeps the cause it had. A latest that drops more often than there are edges + 1 lies behind a cycle, found by following the rules that set each latest. That cycle's rules are then applied alone: if they settle (a loop no longer lowers the value), the latest is set there and counting starts over; if they drop more than one period of their TimeSets (`TimeSet#period`: a week for weekly sets, zero for always/never) plus a day for DST, the cycle is a conflict, its `latest` anchors are dropped and the pass reruns from the horizon.

- Causes: the effort and sequence rules carry their source's cause (`B.end.latest` set by `2026-03-05` gives `B.start.latest` the cause `{ limit: 2026-03-05 }`); a rule from another entry's `earliest` anchor gives `{ id, edge }` of that entry's edge; an own anchor gives `{ limit }`. A latest derived from the horizon is `null` with cause `null`, so an anchor in `latest` to an entry without a latest leaves its holder unlimited.
- Why: the carried cause names the limit a user changes; recomputing from all rules makes ties follow the rule order instead of the sweep order; a tie never switches cause, so a group lock does not end in a circular cause.
- Rejected: a worklist (update counts per value are not bounded by the edge count, which the update cap relies on); the entry's own edge as cause of effort and sequence rules (says nothing to change).
- Why the settle check: availability makes effort and gaps in TimeSets non-linear, so a feasible cycle can drop several times while it slides from the horizon over interval boundaries (office hours: 6 drops with 4 edges), which the cap alone reported as a conflict. With a periodic TimeSet a cycle's rules commute with a shift by the period, so if the cycle settles anywhere below its value, it settles within one period; with calendar time only (period zero) one dropping loop is a conflict, as in Bellman-Ford.
- Fallback bounds: a TimeSet with explicit Intervals has no period, so its cycle may drop SEARCH_LIMIT_YEARS; a cycle still dropping after 10 000 loops, and any cycle after as many settled cycles per pass as there are edges, counts as a conflict. These keep the work bounded; they can only misreport cycles that drop in steps under a week's 10 000th part or graphs with more settling cycles than edges.
- Rejected: a larger cap (the number of drops depends on availability, not graph size); a cap in time over the whole pass (a conflict from the horizon would take years of drops to show).
- `takeAfter` / `takeBefore` live in `core/availability.js`, shared by windows and placement, so placement can import windows without a cycle.
- The effort pulls in both directions (see "The effort pulls the end from the start"). An end's rule from its start is skipped while that start's latest was set by the end itself: that value only rounds the end into availability, and the pair would otherwise form a cycle in the rules that set each latest which settles, hides the conflict cycle behind it and is finally reported as a conflict with no limits. Each rule keeps its last input and result, since a sweep recomputes every rule and takes in sparse availability scan years.

### Placement inside the window: placing sides and resolution

`schedule` computes the windows, then places every entry in anchor order (`placement.js`, `placeEntry`). The order and cycle detection follow anchors in `earliest` lists only (`State#order`); `anchorsOf` with both lists still drives arrows, `dependents` and remove. Anchors in `latest` lists are soft ordering edges: among the entries free to go next, one whose `latest` anchors point to entries not yet ordered waits for them, unless all free entries wait; they never form a cycle. An earliest limit on the first start or the last end makes the whole entry go forward: from the latest of the resolved `start.earliest`, the previous PlannedSlot's end and the start from which the effort ends at the resolved `end.earliest`. When the first start has no earliest limit, it starts where the PlannedSlots, taken back to back backward through availability from the last end's resolved `end.earliest`, begin. Without one, backward from the earliest of the window's `end.latest`, the resolved own `end.latest` limits and the next PlannedSlot's start. An anchor in an `earliest` list resolves against the scheduled edge of an entry placed before; an anchor in a `latest` list does too, else against the window's latest of its entry's edge (shifted by its gap). A group spans its resolved own limits without the window: from the latest `start.earliest` to the earliest `end.latest`, not before the latest `end.earliest`; without a usable `end.latest` it ends at its earliest end. One take of the whole effort places the done part first and the remaining effort right after. `late` is checked once all entries are placed, against the final scheduled edges.

- Why: the window's `end.latest` carries the dependents' limits; own limits resolved against scheduled edges are tighter when an anchor entry sits before its own latest, and keep an entry placeable when its anchor entry has no latest. Dropped conflict anchors are left out of the placing instant (policy A) and still give one `late` each (the `conflict` problem names the cycle, `late` the miss).
- The effort rule pushes `start.earliest ≥ end.earliest − effort` for tasks and milestones, so an own `end.earliest` holds in window and placement; not for groups, whose end follows their children rather than their start.
- Placing sides: `start.earliest` and `end.earliest` forward, `end.latest` backward. A task or milestone with none of them and no window `end.latest` is `missing-limit` (`<id> needs an earliest start or a latest end`); one with only `start.latest` gets a window `end.latest` from the effort and is placed backward from it.
- An `end.earliest` only on the last of several PlannedSlots places backward from it to find the first start, then forward as usual, so other earliest limits on the PlannedSlots between still hold. Rejected: ruling in the spec that `end.earliest` places forward only for a single PlannedSlot and rejecting the shape in spec validation (a valid, readable spec would fail for a reason of placement mechanics); placing the whole entry backward from that end (ignores the earliest limits of the PlannedSlots between).
- Direction per entry: resolves the old gap where PlannedSlots with and without `from` formed two chains that could overlap.
- Rejected: a `latest` anchor always against the window when its entry comes later (a forward-placed anchor entry sits well before its window's latest, so the holder was reported `late` against its real position); placing from `window.start.earliest` (resolves anchors against the anchor entry's earliest, not where it is placed); ordering by all anchors (the usual "end before B starts" plus "B after A" pair became a `cycle` and lost both windows); checking `late` at placement time (an anchor to an entry placed later had no final edge yet).

### Derived values and modules

`slackOf` and `overdueEffortOf` live in `core/derived.js`. `slackOf` is `null` for groups and unscheduled entries, else `{ before, after }`, estimates without a guarantee with a `null` side where no limit sets it (see "Slack before and after from the scheduled edges"). `overdueEffortOf` sums, per PlannedSlot, the ScheduledSlot time before now beyond its done effort; `now` defaults to `nowOf(state)` (`state.js`), which `Core#now` uses too. `scheduledStart`, `scheduledEnd` and `plannedSpan` live in `core/scheduled.js`, so `limits.js` does not import `state.js` (which imports `anchorsOf` from it).

- Slack is per entry: it measures from the first scheduled start and the last scheduled end, not per PlannedSlot; critical and the slack lines follow.
- The `overdue-effort` message rounds the duration down to whole minutes and is left out under a minute; `overdueEffortOf` stays exact.
- `changed` compares `scheduled`, `window` and `missedLatestOf` (see "`changed` is everything a chart draws from the schedule"); causes and missed limits compare by limit identity, so an edit that replaces a limit with an equal one reports the entry. `setNow` changes none of them and reports no entry, though overdue effort changes with now.

### The late mark

The late mark starts at the earliest own end `latest` limit the scheduled end misses (`missedLatestOf`: own limits resolved against where their anchors are, dropped conflict dependencies included), the same misses the `late` problems report; its cause is that limit. An entry whose end only makes another entry miss a limit is critical, not late: it names the entry it pushes furthest with that entry's late label (`Proof 1d late`, see "The critical highlight shows its limit"). Decided by the user (2026-12-09).

- Why: the window's `end.latest` counts a latest dependency from its anchor's latest end, not from where the anchor is, so an entry was marked late for a day its anchor was already marked late for (Translate "4d after end of Draft", Draft late by Proof: Translate 1d late though its limit held against where Draft ends), and the mark switched between the two readings depending on whether a conflict dropped the dependency from the window. A limit passed back from the entries an entry pushes is no limit of its own: marking it late counted the dependent's miss twice and read as if the entry missed a limit (Draft, which has only an earliest start, showed "1d late" with a hover line to Proof's start).
- Rejected: the earlier of the window's `end.latest` and the missed own limit (the earlier rule, see above); resolving latest dependencies against scheduled edges in the window pass (nothing is placed yet when it runs); a label "1d late for Proof" on the pushing entry's own late mark (still reads as its own lateness).

### A new now redraws all bars

`Core#setNow` emits its change event with an internal `nowSet: true`; the facade strips it before emitting and redraws the marks of all bars, since overdue effort changes with now while `scheduled` and `window` do not.

- Why: `changed` keeps one meaning, entries whose drawn schedule changed.
- Rejected: all ids in `changed` (it would mean two things and consumers would get spurious move handling); a dedicated `now` event (can be added if a second consumer appears).

### `changed` is everything a chart draws from the schedule

`schedule` reports an entry as changed when its `scheduled`, its `window` or its `missedLatestOf` changed. The last one changes alone when an entry's `latest` anchor points to an entry that moved: the target's scheduled edge moves, while the holder's position and window (which takes the target's window latest, not its scheduled edge) stay. `Core#preview` lists the same entries.

- Why: the late mark is drawn from `missedLatestOf`, so with `changed` limited to `scheduled` and `window` a late mark was neither drawn nor cleared when only its anchor target moved, during a drag or after the request. One rule in the Scheduler serves the facade's refresh, the preview and hosts alike.
- Rejected: adding `state.dependents(id)` of the changed ids in the facade's refresh and in `Core#preview` (two places to keep in step, and it redraws dependents whose marks did not change).

### A preview carries its lateness

`Core#preview` returns, per entry, `missedLatest`: `missedLatestOf` computed on the State copy. `Bar#showPreview` draws the late mark from it.

- Why: `missedLatestOf` resolves anchors against the scheduled edges of the State it is given; render has only the real State, where the dragged entry is still at its old place, so a previewed late mark measured against the old anchor target (Translate read `4d late` instead of `2d late` while Draft was dragged 2d later).
- Rejected: exposing the copy State to render (render would compute scheduler results on a State it does not own); resolving in render against the previewed values (duplicates the core's anchor resolution).

### The effort pulls the end from the start

The latest pass has the twin of the pushing effort rule: `end.latest ≤ start.latest + effort` (in availability) for tasks and milestones, besides `start.latest ≤ end.latest − effort`. So an entry with only a `start.latest` gets a window `end.latest` and is placed as late as possible from it: a task ends its effort after its `start.latest`, a milestone sits at it.

- Why: the end is the start plus the effort, so the start's latest limits the end; without the rule such an entry passed validation and was then `missing-limit` while its window showed the limit. It also tightens windows wherever a `start.latest` (own or pulled by a dependent's `earliest` anchor on the start) is tighter than the end's own latest, and it finds conflicts through a `start.latest` that were missed before.
- Not for groups: a group's end follows its children, not its start plus an effort, as in the pushing rule.
- A task's `start.latest` is missed (`late`) only when available time lies between the limit and the scheduled start. Milestones and groups keep the calendar comparison; the message duration stays calendar time, like an end's.
- Why: a gap before the start is equivalent to starting at the limit in work time. A `start.latest` in unavailable time (or at the end of availability) gives an end whose backward placement starts at the next available instant, after the limit, which is as early as the task can start.
- Rejected: rounding `start.latest` back in the window rule: there is no clean target, because availability is half-open and the result would be a 1 ns ScheduledSlot.
- Rejected: tightening `missing-limit` to require an earliest limit or an `end.latest` (forbids a readable spec, "start this by Friday", that the window model can place).

### Edges and sides name the limits

An entry has `start` and `end`; each takes `earliest` and/or `latest` (one limit or a list) or `at` (a lock: both the same). A limit is a time or an anchor `{ after | before: '<id>.start|end', gap? }`, with string forms `'design.end'`, `'1d after design.end'`.

- Why: the field names say which edge is limited and from which side, with no vocabulary to learn (bound, reference, offset), and the same fields serve tasks, milestones and groups. A bare id keeps the usual meaning: after the other entry's end, before the other entry's start.
- Rejected: keeping `from` / `until` and adding keys for the other edges (two vocabularies, `from` meaning "earliest start" only by convention); `notBefore` / `notAfter` (the edge stays implicit).
- Retired: `from`, `until`, `<id>.end + 2d`; no aliases, since backward compatibility is not required. `invalid-spec` names the new fields.

### Gaps instead of offsets

An anchor has a non-negative `gap`, in calendar time or in a named TimeSet (`gap: { duration: '1d', in: 'office' }`), and `after` or `before` says which way it lies. `after A` with `earliest` means E ≥ A + gap, `before A` E ≥ A − gap; with `latest`, E ≤ A + gap and E ≤ A − gap.

- Why: a sign on an offset made `+2d` in an `until` mean the opposite of in a `from`; a word and a non-negative gap read the same everywhere. A gap in a TimeSet is the one way to count working time between two entries.
- Rejected: signed offsets (the confusion above); preference offsets (a soft gap; belongs to project 3 with `prefer`); gaps in months or years (no fixed length: `non-exact-gap`).

### Dependency and offset, not anchor and gap

A limit relative to another entry's edge is a **dependency** (spec `{ after | before: 'A.end', offset }`), its duration an **offset**; **anchor** means only the edge a dependency hangs from, **gap** only a break between ScheduledSlots (user, 2026-12-08). The sections above keep the old words as history.

- Why: "anchor" had drifted from the point to the connection and meant both. An inward gap is a confusing name for what is an offset of a dependency. "Dependency" is the common name in Gantt charts and reads right for `latest … before` too ("A's end depends on B's start"). Signed offsets stay rejected ("Gaps instead of offsets"); only the name changes.
- Rejected: keeping both names; "relation" (reads as a related topic, not as something that sets the timing); "link" (taken by the cause link).

### The window is a computed layer; the entry stores only `scheduled` and `window`

Planned (user), window (computed: earliest and latest of every edge, with causes) and scheduled (a position inside the window) are three layers. The Scheduler writes `scheduled` and `window` and nothing else; slack, critical, late and overdue effort derive from them (`derived.js`).

- Why: one source of truth; the window answers "what can this entry do" for the chart and later for dragging, and any derived value stays consistent with it.
- Rejected: stored `slack`, `latestEnd` and `latestEndSetBy` fields (three values that must agree with each other and with `scheduled`).

### Monotone propagation until nothing changes

The windows come from rules that only raise an earliest or lower a latest, applied until nothing changes, in both directions (details: "Window passes").

- Why: exact with availability, where effort and gaps in TimeSets are monotone but not linear, and one mechanism replaces the one-way phases and the special cases they needed (`movesWith`, pushing work to now).
- Rejected: a plain Simple Temporal Network on calendar time (windows would contradict placement wherever availability has gaps); keeping the three phases and adding `start.latest` and `end.earliest` (still one-directional, with a special case per new kind of limit).

### Conflict policy A: earliest limits win, latest limits give way

Limits that leave a window empty are a `conflict`. Policy A decides it: an anchor in a `latest` list never pushes its target later, it only limits the entry that holds it. The Scheduler reports `conflict` (limits named by `describeLimit`), drops the `latest` anchors in the cycle and reruns the pass; the holder is then `late` against each dropped limit. Example: Translate starts after Draft ends, must end 2d after Draft ends and needs 3d; Draft's window is untouched and Translate is late.

- Why: a latest limit of a dependent should not move the work it depends on; the user sees the miss on the entry that cannot make it.
- Rejected for now: flagging all limits equally (no bar is placed predictably); a strength per limit (needs `prefer` and precedence, project 3, where the policy becomes configurable).
- Project 3 made it the default of the option `conflicts` (`'resolve'`); see "Conflict policy flag".

### Conflict policy flag: own times win, dependencies give way

Option `conflicts: 'resolve' | 'flag'` (user, 2026-12-08; State field `conflicts`, `Core#setConflicts`, facade option). Under `'flag'`, a dependency that contradicts the entry's own times gives way. Resolves the issue "configurable conflict policies".

- Own times: the window each entry's fixed limits and efforts leave on their own (`ownWindowsOf`), so an end time also bounds the start through the effort. An entry without own times is unaffected and still follows its dependencies, under policy A.
- Gives way, not dropped: the dependency counts only up to the own bound (an `earliest` one pushes to at most the own latest, a `latest` one pulls to at most the own earliest), so the entry keeps its scheduling direction. Rejected: dropping it (an entry whose only `earliest` gave way lost its direction and became `missing-limit`).
- Decided twice, with the instants each stage has: the earliest pass against the anchor's window (so the dependency pulls nothing on its anchor and slack stays honest), and scheduling against the anchor's scheduled edge (which a placement may put later). Both feed `givenWay` (`state.givenWay`); a dependency in it is never `late` (`lateProblems`, `missedLatestOf`) and is reported once as `dropped-dependency { ids: [holder, anchor], limit, edge }`.
- A new `dropped-dependency` refuses a drag step like a new `late` (`refusalOf`), kept ones by limit like `late`. A move of the anchor already stops earlier: the dependency's pull on the anchor's latest ends its slack at the own time.
- A global switch with no memory of which limit was edited (spec, my call). Rejected: a strength per limit (would change the spec format).

### Now is not a limit yet

Now only marks overdue effort (remaining effort scheduled before now, the problem `overdue-effort` and the overdue mark); it does not move or limit anything. Pushing remaining effort to now becomes a policy in project 3.

- Why: placing by limits alone keeps the schedule independent of the clock, so equal specs give equal charts and a new now changes marks, not positions (see "A new now redraws all bars"). This replaces "Only remaining effort is placed from now on".
- Rejected: keeping the push in placement (a special case that decided conflicts implicitly and made every load depend on the clock).

### Slack before and after are estimates

`slackOf` returns `{ before, after }`: an estimate, without a guarantee, of how far a drag can move the bar earlier or later (details in "Slack before and after from the scheduled edges"). Critical means `after` is zero or negative; the chart draws each side as a slack line labelled `1d`.

- Why: the window resolves anchors against the other entries' windows, so a bar could show slack and be late at once. Slack reads the scheduled edges instead, and drags stop exactly where the Scheduler says (see "Drag stops come from the Scheduler"), so the estimate only has to look right. User, 2026-12-07: keep it simple, judge by feel.
- It may overstate across unavailable time (a working day pushed over a weekend) and where followers move earlier with the bar.
- Rejected: slack as the distance to the window (disagrees with the schedule); a safe, understating estimate (too complex for now); names float (jargon, ambiguous between total and free), idle, leeway, `earlier` / `later` (replaced by the side).

### "Overdue" renamed "late"

The shade past a latest limit is `late` (classes, helpers, theme variable `--g-late-color`, problem `late`), and "overdue" is kept for remaining effort before now (`overdue-effort`).

- Why: the problem code was already `late`; "overdue" now names the other, clock-related idea and the two marks must not share a word.
- Rejected: calling both overdue (the marks mean different things and have different fixes: shorten or move earlier versus record progress or move later).

### The superseded arbitration options

The arbitration-policies design (`archive/specs/2026-12-06-arbitration-policies-design.md`, with its plan) is superseded by the windows design and kept for its option analysis. It proposed Scheduler options (`overdueEffort`: `'pushToNow'` or `'flag'`; `chooseLatestEndBy`; `placeWithoutFrom`) and Planner options (`dragUnstartedBeforeNow`, `dragReferencing`, `resizeKeeps`) on top of the three phases. Not built as options: overdue effort is flagged (the `'flag'` value) without an option, and the rest wait for the policies of project 3 on top of windows.

- Why: the options patched the one-directional phases, and the range model decides conflicts by one named rule (policy A) instead; the overdue-effort part and the rename to late carried over.
- Rejected: building the options on the old phases first (the work would be thrown away by the window model).

### Input is its own layer

Pointer and scroll handling (drag state, gesture to edit, preview and request, hovers, clicks, host events) live in `src/input/`; `src/render/` draws only and exposes draw methods (`Bars#showPreview`, `showCause`, `Bar#showDateHighlight`, `Grid#showHighlightLabel`, `Chart#updateAdjust`, …). Input may import render; nothing but the facade imports input (pinned by a test). Input binds by delegation on the container and SVG, once per chart.

- Why: render and interaction change for different reasons; a renderer without listeners can be driven by other input (keyboard, touch, tests) and redrawn freely.
- Consequences: a re-render mid-drag no longer ends the drag (the drag holds the entry id, not the bar); handle hover is CSS `:hover` instead of an `active` class; the never-set `.bar-wrapper.active` style is gone.
- Rejected: per-bar listeners attached by input after each render (render would have to call back into input, or the facade after every redraw); keeping drag in `Bars` and moving only hovers (the drag is the bulk of the input).
- Left in render: `Popup` binds the `popup` option's action buttons, as part of the widget the host configures.

### Drag feel: magnetic display, rubber band, glides

While dragging, the bar is shown where the pointer pulls it, not where the edit will land. The shown x is the pointer's x run through a sine map around the nearest snap point (`magnetic`): sticky at the snap point, free half a step away. The preview and the released edit still use the nearest snap point, so the feel never changes what is requested. The map is a blend of the single sine map and the sine map applied twice, weighted by `MAGNETIC_PULL` in `src/input/feel.js` (higher pulls tighter; the value is still being tuned).

- Why: snapping every step reads as jumpy; the pull keeps the bar under the pointer while still showing where it will go.
- Rejected: free dragging with a snap on release (the preview jumps at release and the shown bar disagrees with the preview); a threshold that flips at a fixed distance (a visible jump); the single sine map alone (the user found it too loose); a power curve (a steep flip at half a step). A threshold and free snapping were tried: the threshold made the bar jump at the flip, and free dragging left the shown bar off the previewed position.
- Progress is magnetic in available time, gaps excluded, because progress is measured in effort, not calendar time.

### Rubber band when the drag stops

`rubberBand(d) = sign(d)·L·c·|d| / (L + c·|d|)` with `L = 120` px and `c = 0.55` (`RUBBER_REACH_PX`, `RUBBER_STIFFNESS`): the bar follows the pointer with growing resistance to the overshoot `d`, how far the pointer is past where the drag is stopped. It applies when the drag is not granted, granted with a cause, a resize at its minimum length, or progress past the bar's ends. When the Planner merely adjusts a position, the bar follows the pointer instead.

- Why: resistance says that something stops the drag; an adjusted position is not a stop, and a bar that resisted there would look blocked.
- Rejected: rubber on any mismatch between the snapped position and the pointer (it fires on every ordinary snap); a hard stop (no sense of how far past where the drag is stopped the pointer is).

### Animation loop in render, not CSS transitions

`Motion` in `src/render/` runs a spring per edge offset (start, end, progress) of each bar with `requestAnimationFrame`, only while an offset springs. Bars draw at their rest edges plus offsets. The spring is sub-stepped at 16 ms or less (semi-implicit Euler diverges above about 24 ms with these constants) and a frame is capped at 100 ms.

- Why: arrows, cause lines, labels and shades are computed from the bar's edges and cannot follow a CSS transform; one loop moves them all. An offset drawn by the bar is also the single source for a grab mid-motion.
- Rejected: CSS transitions or transforms on the bar group (arrows and cause lines stay behind); animating whole layers (the dragged bar and its dependents move differently); one big time step per frame (unstable after a long frame).
- Grabbing a bar mid-motion holds it at its shown edges, so the drag starts from what the user sees, not from the rest edges.
- Bars that a preview moves glide from where they were shown. A full render cancels all motion.

### Reduced motion steps without glide

`prefers-reduced-motion: reduce` behaves as `drag_snap: 'step'` and `glide: false`. `drag_snap: 'step'` never starts the loop: `glide` has no effect in step mode, so bars a preview moves jump like the dragged one.

- Why: the magnetic display and the springs are motion; the snapped position without them is the same information. Step mode is the low-compute fallback, and a glide in it would start the loop.
- Rejected: a separate option for reduced motion (the media query says it already); keeping the settle (it is motion too).

### Scrollbars hidden by default, auto-scroll while dragging

The option `scrollbars` is `false` by default (`hide-scrollbars` class); the chart scrolls by wheel, touch, drag and auto-scroll. While any drag runs, `AutoScroll` scrolls each animation frame when the pointer is within 40 px of the container's left or right side, faster the deeper it is, at the maximum speed past that side (the pointer is tracked on `document` during a drag), and stops when `scrollLeft` stops changing.

- Why: the scrollbar frames a chart whose range is large and mostly empty; auto-scroll makes dragging a bar far in time possible without letting go.
- Rejected: scrollbars shown by default (they take rows from the chart and invite scrolling a range with nothing in it); speed by pointer movement (a still pointer in the zone must keep scrolling); stopping at the side (a pointer that leaves the container would stop the scroll).

### Options `drag_snap`, `drag_rubber`, `glide`, `scrollbars`

Facade options in snake_case with defaults in `DEFAULT_OPTIONS`: `drag_snap` `'magnetic'` or `'step'`, `drag_rubber`, `glide`, `scrollbars`. The demo has one chart with switches for the first three via `updateOptions`.

- Why: the feel is taste; hosts that want a plain chart switch it off.
- Rejected: one `feel` preset (the parts are independent).

### The Scheduler step is "scheduling", not "placement"

The Scheduler step formerly called placement (`placeEntry`, `placement.js`) is now scheduling (`scheduleEntry`, `schedule_entry.js`), so that "placement" names the field. Earlier entries keep their wording.

- Why: `placement` is the user-facing field for a bar's default position inside its slack; one word, one concept.
- Rejected: naming the field otherwise (`slackPosition`, `offset`, `slackPlacement`): `placement` reads best for `'+2d'` / `'-2d'`, and the Scheduler's internal step was the easier name to change.

### Placement inside the slack

An entry may carry `placement: '+2d' | '-2d'` (tasks and milestones; `invalid-spec` on groups and for months or years, like gaps; a zero placement is dropped). The Scheduler starts the first PlannedSlot that much available time (elapsed time for a milestone) after the earliest allowed start, or ends the last that much before the latest end, then schedules the effort as before. A `+` placement gives way where the last end would be late; neither sign moves the bar before the earliest allowed start. A `+` placement on an entry scheduled from its end, or a `-` one without a latest end, is ignored with the problem `unusable-placement`. This pulls forward part of the "preference offsets" deferred to project 3 above.

- Why: a drop should write where the bar sits in its slack, relative to what sets that slack, so the bar moves with its anchors and narrows nothing.
- The earliest allowed start a `+` placement counts from is where the Scheduler starts the entry without one, so an entry with only an earliest end measures from the start that meets it.
- A `-` placement counts from the latest end the Scheduler schedules by, which includes the window's latest end (the dependents' latest limits), not only the entry's own latest limits. Why: counting from own limits only would let a `-` placement make a dependent late, and this latest end is where the Scheduler puts an entry without a placement. A `-` placement works on entries scheduled from their start too.
- Rejected: a placement as a limit (it would narrow the slack and make bars late); measuring in elapsed time for tasks (a `+2d` across a weekend would land on the weekend, not two working days later); counting a `-` placement from the entry's own latest limits only, as the spec Term literally says (see above).

### Slack before and after from the scheduled edges

`slackOf` returns `{ before, after }`, an estimate (drag-stops spec, "Slack for display"). Points the spec leaves open:

- Slack after is total slack along push paths (`pushesOf`): one graph per entry of the edges it pushes through usable `earliest` dependencies that have not given way, each dependency weighted by its slack (from where it puts the edge to where the edge is scheduled, so a placement gives way too). `after` is the least sum of dependency slacks plus the distance to a `latest` limit; `criticalLimitsOf` and `criticalDependenciesOf` (the critical path, drawn red) read the same graph. Why: a placement and a dependency's slack give way before anything is late; counting pushed entries as moving at once made a whole relaxed chain critical when its last entry sat at its latest, and a stand-in rule for red arrows (a limit shared by both entries) reddened dependencies with slack (user, 2026-12-09). Rejected: adding a no-slack condition to the stand-in rule (two pieced checks instead of one definition).
- A pushed group moves only its edges anchored to a pushed edge; a task or milestone moves whole. Why: a group spans its limits, so `start: { at: 'A.start' }` moves its start with A but not its end; counting both edges made every entry feeding a group critical.
- `latest` anchors on pushed edges don't count: they move along with the drag (D's `end.latest: '2d after A.end'` does not limit A).
- `before` reads the same graph backwards (`followingBack`): a pushed edge follows the entry back as far as its pushers do plus the dependency's slack, and only until an `earliest` limit that does not move holds it (a placement moves back with it). A `latest` dependency on a pushed edge limits the entry where its anchor follows back further than its holder (an edge not pushed stays), so a group `end: { at: 'C.end' }` does not limit C earlier, and a follower held by its own time leaves the dependencies on it out. Why: counting every follower as moving back all the way understated slack before (user, 2026-12-09: a clean fix). Cost: about 20 % more time where available time is measured over long spans; that measuring is most of `slackOf`'s time anyway.
- Every distance is in the entry's own unit (available time, elapsed time for a milestone), also for limits held by other entries. Why: one unit per slack value; the drag moves this entry.
- `schedule()` lists in `changed` every entry whose slack may read a rescheduled entry (`slackReadersOf`), without comparing slack. Why: computing `slackOf` for every entry before and after each run would put it into `Core#preview`'s per-step cost. Rejected: comparing `slackOf` snapshots (exact, but O(entries × pushed) per schedule). Cost: some entries are redrawn although their slack did not change.
- Only usable anchors push (an anchor with a gap in months or an unknown TimeSet does not resolve, so it pushes nothing).
- `allowedEdgesOf`'s `limit` for a latest allowed end the window sets is the window cause's limit, `null` when another entry's edge sets it (`{ id, edge }` carries no limit).
- Rejected: the literal rule (every pushed entry's own `latest` limits, both edges): it marks A critical in the spec example through the group's `at` limits and through limits anchored to A itself.

### Move and resize write a placement

A `move` writes the placement that puts the entry at the new start and keeps every limit; a `resize` changes the effort and writes the placement for the edge the entry is scheduled from. A placement below zero is rejected `outside-slack`; its `limit` field names the limit that sets the edge the placement counts from (`null` when another entry's edge sets the latest allowed end, then the message names none). Points the spec leaves open:

- Only an entry without any limit keeps a fixed-limit move: it gets a fixed `start.earliest` and its placement is cleared. An entry with limits but no side to count from (an anchor that does not resolve: unusable gap, unknown TimeSet; or not scheduled yet) is `invalid-edit` (`<id> has an unresolved limit`). Why: drags add no limit; such an entry already carries the anchor's problem. Cost: it can't be dragged until the anchor is fixed. Rejected: writing a fixed limit (silently changes what the entry means).
- A `-` placement counts from the entry's last end; a resize of the first PlannedSlot's end leaves the last end, so the placement stays.
- A move whose span finds no available time after the new start is `no-available-time` (the Scheduler's problem code). Why: `shiftInAvailableTime` leaves the instant unmoved there, and a `-` placement would count from a wrong end.
- `allowedEdgesOf` computes the earliest allowed start from `resolvedLimits` and the entry's current PlannedSlots instead of reading one the Scheduler stored. Why: a resize changes the effort, and the earliest allowed start of an entry scheduled from its earliest end depends on it; a stored one would count a resize end's placement from the old effort. Cost: one `earliestAllowedStart` per call (only an entry with an earliest end walks its effort).
- A move later than a limit is not rejected by the Planner: a `+` placement gives way or the move makes the bar late; stepping refuses that step (drag-stops spec). So a `start: { at }` entry moved later is granted and late; only earlier is `outside-slack`.
- `Planner#clamp` returns `{ edit }`; the cause of a drag stop comes from the preview's refusal.
- Rejected: keeping the earliest-anchor clamp (the placement writer rejects instead; stepping stops the drag); bounds from exact slack (replaced by stepping).

### The preview's refusal

`Core#preview` adds `refusal: { cause: { instant, limit } } | null` (drag-stops spec, "New problem", "Cause"). Points the spec leaves open:

- Problems are compared by identity: a `late` by its limit object, edge and ids, a `conflict` by its ids and limit objects as sets (cycle order may differ). Why: the preview's State copy shares the limit objects, and a keyed lookup keeps the per-preview cost at one pass over the preview's problems. Kept problems are indexed once per `load`, granted `request` and `setNow`.
- A conflict's limit "on the dragged entry" is one of the dragged entry's own limits.
- The cause instant is the cause limit resolved against the preview's scheduled edges.
- The dragged edge counts as landed elsewhere only when available time lies between it and the asked instant (elapsed time for a milestone). Why: an edge asked in unavailable time (a weekend) lands at the next available instant; comparing instants would refuse every step onto a weekend.
- A dragged edge landed elsewhere names the limit that set where it landed, from the preview's window: landed later, the earliest cause of that edge; landed earlier, the latest cause of the end (a `+` placement gives way to the window's latest end). A cause carried from another entry's edge (`{ id, edge }`) is followed to its limit, so a move giving way to a dependent's `latest` limit names that limit, not the entry's own end `latest`. Rejected: the entry's earliest-resolving own end `latest` limit (names the wrong limit when a dependent's limit is tighter).
- Without a limit to name (a rejection without `limit`, a window side without a cause), the cause's `limit` is null and its `instant` is where the edge landed, null for a rejection without `instant`. The `outside-slack` rejection carries `instant`, the allowed edge its placement counts from.
- `Core#problems` exposes the kept problems (read-only getter).

### Limit edits may create problems

A `time` or `offset` edit is never refused for a new `late`, `conflict` or `dropped-dependency` problem; the problem shows in the preview and after the request. A `time` step whose edge would not land where asked is still refused. Decided by the user (2026-12-09).

- Why: writing a limit that cannot hold is a fair thing to plan, and the problems say what it costs. Before, a `time` edit could make its own entry late (under `effortFit` `'flag'`) but not another entry, and an offset drag could not go back from 4d to 2d into the conflict the chart was loaded with (Translate), since that conflict was no longer among the kept problems.
- Rejected: refusing offset edits only (time and offset drags are one gesture in the limit mode); allowing only problems already there at the drag's start (the case above).

### Removing a limit never leaves an entry unplaceable

An `undepend`, `rewire` or `untime` edit that would leave its entry without the limits the Scheduler places it by (`isPlaceable`: an earliest limit or a latest end; for a group an earliest start and an end limit) is rejected with `missing-limit`. Decided by the user (2026-12-09).

- Why: the entry would get no schedule and no bar. Double-clicking Delivery's only latest end left it unplaced while the old drawing stayed, and the next full redraw (removing Print's dependency) dropped Delivery and its arrow to Review, which looked like a side effect of that removal.
- Rejected: granting the removal and showing the `missing-limit` problem with the bar gone (a double-click that deletes a bar is too easy to do by accident).

### Drags step through the preview

A move or resize steps from its accepted position toward the pointer's snapped position, one `Core#step` per `Core#preview`, within `STEP_BUDGET_MS = 8` per frame and at least one check per frame (drag-stops spec, "Stepping"). Points the spec leaves open:

- The stepping is a pure unit in `src/input/drag.js` (`dragSteps`, `aim`, `stepToward`), the `requestAnimationFrame` wiring stays in `Drag`. Why: testable with a stub core; the snap step comes from `Core#step`, so input does not snap on its own.
- A pointer move in an idle frame checks its frame's steps at once; a move while a frame is pending only aims. Why: a small drag previews without a frame's delay (and DOM tests stay synchronous), and a frame spends one budget however many moves arrive. Rejected: checking only in frames (a frame of lag on every step).
- A step is refused for a refusal, a rejection, or a resize held at its minimum length; the last two may have no cause (`{ instant: null, limit: null }`), so no cause line is drawn.
- Release requests only the accepted edit. A rejected step is no longer sent on release, so a drag emits no `reject` event. Rejected: sending the refused edit to report it (it would apply a refused step or report a rejection the drag never showed as one).
- Stepping back after a refusal checks each step again instead of caching the checked ones. Why: simple; a return costs one preview per step.
- `Bars#showPreview(preview, draggedId, cause)` takes the cause separately: the accepted step's preview has no refusal, and the refusal can stand at the start, where there is no preview.

### `move_writes: 'gap'`

Superseded by project 3 (limit editing): removed with the option. Why: a mod-drag on a bar handle writes times, and offsets are edited on their own dependency; a move that rewrites an offset mixed the two.

A Planner mode (`Planner#setMoveWrites`, `Core#setMoveWrites`, facade option `move_writes`) in which a `move` changes the gap of the own anchor that sets the earliest allowed start (latest allowed end for an entry scheduled from its end) and keeps the placement (editing-and-visuals spec, "Move_writes"). Points the spec leaves open:

- The anchor is the `limit` `allowedEdgesOf` reports, found in the entry's lists by identity. Why: one source for "the limit that sets it", also with several own anchors. When an own time sets it, or no own limit does (`limit: null`), the move writes the placement.
- The new gap is the distance, in the gap's TimeSet or calendar time, from the anchor's resolved edge to where the limited edge must be so that the kept placement puts the entry where it was moved: the new start shifted back by the placement in available time (the new end shifted forward, for an entry scheduled from its end), then carried through the PlannedSlots' effort, back to back, to the edge holding the anchor. Why: a move lands where asked also across unavailable time, with a placement and with an anchor on the other edge (`end.earliest`, `start.latest`). Rejected: adding the distance the start (or end) moved (lands elsewhere across unavailable time with a placement or an anchor on the other edge, and stepping then refuses the step); zeroing the placement (the spec keeps it).
- A gap below zero is `outside-slack` with the anchor as `limit` and the anchor resolved with a zero gap as `instant`, so stepping stops at gap zero with a cause line there.
- Any value but `'gap'` is `'placement'`, without a problem. Why: the other enum option, `drag_snap`, is not validated either. Rejected: an `invalid-option` problem (only `now` reports one, since an unparseable time has no obvious fallback).
- The preview's Planner copies the mode, so stepping previews what the release requests.

### The `gap` edit

Planner edit `{ type: 'gap', id, edge, list, ref, gap }` writes the gap of one anchor, for the gap handles. Points the spec leaves open:

- `ref` is the anchored edge `{ id, edge }` (the shape of a cause carried from another entry's edge); the facade takes `'<id>.<start|end>'` and `gap` as a spec duration. Why: an anchor is identified within a list by its entry and edge. Two anchors to the same edge in one list (`after` and `before` sides) are not told apart; the first is written.
- A negative gap is `invalid-edit` with the anchor as `limit` and the anchor at gap zero as `instant` (null when it does not resolve), unlike a move, which is `outside-slack`. Why: the gap is asked for directly, not reached by a placement or a move's span.
- The edit reuses `withLimitReplaced` and `non-exact-gap` (from the Scheduler's anchor problems); it keeps the placement, so the bar follows through the scheduler.

### Offsets flip their side

The `offset` edit (was `gap`) names its dependency by `{ id, edge, list, ref, side }`, and a negative offset flips `side` (`after` ↔ `before`) and writes the absolute value, keeping `offsetIn` (project 3, phase 3). Supersedes the second and third points of "The `gap` edit".

- Why: an offset dragged past zero keeps going as an inward offset instead of stopping; `side` tells an `after` and a `before` dependency to the same edge apart, which the flip makes common. The list stays: `earliest` after A.end minus 2d is `earliest` 2d before A.end.
- A flip onto the other side's existing dependency to the same edge is `invalid-edit`. Rejected: merging the two (one gesture would delete a dependency).
- `offsetAt` was already signed; it stays measured against the dependency the drag started with, since previews run on copies and the key does not change until the release.

### Wiring edits

Planner edits `depend { id, edge, ref }`, `undepend { …key }` and `rewire { …key, to: { head, tail } }` create, delete and retarget one dependency, for the terminal drags of phase 4 (project 3, phase 3).

- The type comes from the pair of edges (`dependencyTypeFor`): end → start `earliest … after`, start → end `latest … before`, equal edges by their scheduled instants, a head at or after its tail `earliest … after`. Why: the spec's rules; the Planner reads the instants from the State, so the edit needs no position. An unscheduled edge counts as following.
- `depend` writes offset 0 and nothing else; `rewire` keeps the offset and `offsetIn` and derives list and side again (my call in the spec).
- A dependency already there (same ref, edge, list and side) is `invalid-edit`, as for a flip onto one. Why: the key would name two dependencies.
- `rewire` removes, then adds through `depend` and `#write` (cycle, unknown ref), and puts the old entry back when refused. Rejected: a tentative copy of the State (two entries change; the Planner writes in place everywhere else).
- The facade re-renders after a wiring edit like after `add`, and the preview carries the entries a dependency edit writes. Why: arrows and order change though the schedule may not.

### The `time` edit

Planner edit `{ type: 'time', id, edge: 'start' | 'end' | 'both', instant }` writes a time limit, for Shift-drags on bar handles (project 3, phase 2). `start` writes into the first start's `earliest`, `end` into the last end's `latest`; the instant is snapped like a move.

- The own time that counts in the written list (the latest in `earliest`, the earliest in `latest`) is replaced, in both lists of the edge, so an `at` lock stays `at`; without one, the time is appended beside the dependencies. Why: one time per gesture, and times that can never set the edge do not pile up; a dependency that sets the edge keeps holding, and the drag stops where it holds.
- Under `'flag'` a `time` edit may make its own entry `late` (the span too short for the effort shows as late); since "Limit edits may create problems", it may make other entries late too.
- A milestone writes like a task: `start` its earliest, `end` its latest, `both` the two at one instant (its effort is zero). Groups are `invalid-edit` (they change only through dependencies). Decided by the user (2026-12-09): a milestone's two handles had written one time on the edge it is scheduled from, so a set start handle showed its latest end and read as an earliest (Delivery, with only a latest end, showed 4d slack before next to a "set" start handle). Rejected: one handle for the one time (hides that a milestone has an earliest and a latest like any entry).
- A placement counted from a written edge (`+` from the start, `-` from the end; any for `both`) is cleared. Why: the edge lands where it was dropped, not a placement away from it.
- `both` writes the start time and an end time one total effort of available time later, and keeps the effort (user, 2026-12-08).
- `effortFit` (`Planner#setEffortFit`, `Core#setEffortFit`, the facade option `effort_fit`): `'flag'` (default) keeps the effort, so a span too short shows as `late` and one too long as slack; `'fit'` changes the first PlannedSlot's effort by the available time the edge travels from its scheduled position, as a resize does (`non-positive-effort` below zero). A Planner mode because the Scheduler never writes `planned`.
- Rejected: writing the instant into whichever list the edge already uses (a latest start would become a deadline nobody sees); a per-edit effort flag (the user wants one behaviour per chart).

### Gap bars

Drawn by `Bar#drawGapBars` from the pure `gapBars` (`src/render/gaps.js`). Points the spec leaves open:

- A gap bar is the bar's height less `GAP_BAR_WAIST = 2` px each side, with the bar's corner radius, filled with the entry colour or `--g-slack-line-color`, at `--g-gap-opacity: 0.25`. Why: the default bar is white in the light theme, so the bar's colour would be invisible; the slack line's grey reads on both themes. The waist is a JS constant because an SVG attribute cannot read a CSS custom property.
- Each gap bar follows the shown offset of the edge it limits (start side: `shownOffset.start`, end side: `shownOffset.end`) instead of the whole bar group's. Why: during a resize the gap stays attached to the edge it limits, as during a move.
- A gap bar is attached to the bar: it spans `[start - gap, start]` or `[end, end + gap]` and moves with its edge. Why: a gap is a buffer outside the bar that the bar follows when its gap changes (user, 2026-12-06). Gaps inside the bar (`end.earliest: 1d after X`), on inner PlannedSlot edges, with `before` in `earliest` or `after` in `latest` (they allow overlap) draw no gap bar; their arrow and hover text still show them.
- `outerAnchors(entry)` in core lists `{ edge, list, limit }` for the first start and last end; `gapBars` filters it, and the edge arrows (Task 10) can reuse it. Rejected: reusing `anchorsOf` (it loses the edge and list and walks every PlannedSlot).
- `limitHint` (the sentence) and `gapHint` (the sentence plus the drag advice) are separate so the arrow hover text can reuse the sentence. A TimeSet gap reads `1d after end of Design in workdays`, as `describeLimit` writes it.

### Gap handles

A `.handle.gap` per gap bar; a drag on it steps through the preview like a move and ends in one `gap` request (editing-and-visuals spec, "Gap handles"; drag-stops spec, "Stepping"). Points the specs leave open:

- The loop steps the edge the anchor limits (the first start for an `after` anchor in `start.earliest`, the last end for a `before` anchor in `end.latest`), and the core turns each stepped instant into a gap (`Core#gapAt`). Why: one stepping loop for every drag; input does not measure. Rejected: stepping gap durations (the loop, the snap and the magnetic map all work on instants).
- The candidate gap is measured from the gap's outer end (the limited edge shifted back by the current gap). Why: gap bars are attached to the bar (`[start − gap, start]`), so the outer end is what the user sees and the spec keeps; the measure is continuous from the grab point, also where this anchor does not set the edge. Where the outer end is the anchor's edge (no placement, this anchor sets the edge), it is the anchor's resolved edge. Rejected: `#writeGap`'s measure from the anchor's resolved edge, taking the placement off first (lands where asked while this anchor sets the edge, but needs the placement walk through the PlannedSlots and jumps where another limit sets it). Consequences: when another limit sets the edge, the drop lands short of the pointer by this anchor's slack (the bar starts moving only once the gap passes that limit, then trails the pointer by that slack); with a TimeSet gap and a placement in available time, `edge − gap` and `anchor + placement` need not coincide, so the bar may land a step off (a guess, untested). The Planner's negative-gap rejection names the anchor's edge as `instant`, so the cause line stands there.
- With a gap in a TimeSet, `Core#step(instant, direction, anchorKey)` steps one snap step of that TimeSet's time, then snaps in calendar time. Why: each step changes the gap by one snap step instead of crossing time outside the TimeSet in steps that leave the gap unchanged; snapping keeps the bar's edges on the chart's snap points. Rejected: snapping the pointer's target in the TimeSet (needs the anchor as origin in `snap`; the target stays a calendar snap point).
- The preview's entries carry `planned` and always include a `gap` edit's entry, so the dragged bar draws its new gap (the gap's outer end stays put while the bar moves; the gap bar grows or shrinks while the bar stays).
- `anchorKey` names `{ id, edge, list, ref }`, a `gap` edit without its gap, which identifies an anchor; `anchor` stays the limit. Why: one name per concept.
- The handle sits at the horizontal middle of its gap bar and moves with it (redrawn with each preview, offset with the gap bar), so it stays at the middle as the gap grows or shrinks; the drag still steps the edge, so the bar moves with the pointer while this anchor sets the edge and the gap absorbs the move. Resize handles are centred on the bar's edges, at draw time and on update. Why (user, 2026-12-07, after trying it): a gap handle next to the resize handle was almost impossible to pick apart from it, and a resize handle inside the bar looked odd. Rejected: the handle at the gap's outer end (user: a left drag there would shift the bar right); just outside the bar's edge (beside the resize handle).
- A gap handle keeps at least `ZERO_GAP_HANDLE_DISTANCE = 10` px from the shape's edge (the diamond's tip for a milestone): mid-gap when the drawn gap bar is at least twice that wide, else at that distance, as for a zero gap. Why: in Week and Month view a 1d gap is a few px wide, and a centred handle would cover the resize handle or the bar.
- A gap bar or gap handle never covers the bar's own click surface: `outsideShape` clips a gap bar to the outside of the drawn shape, so a milestone's start gap ends at the diamond's left tip and its end gap starts at its right tip (user, 2026-12-07: Launch's gap bar blocked the milestone's click surface). A milestone gap shorter than the half diagonal then draws only its handle, as a zero gap does. The slack lines still start at the gap's outer end, which clipping does not move.
- A zero gap draws no gap bar but keeps its handle, centred `ZERO_GAP_HANDLE_DISTANCE` px outside the edge (outside the diamond's tip for a milestone), shown on hover like the other handles and carrying the gap bar's hover text. Why (user): a gap dragged down to zero lost its handle and could not grow again. `gapBars` now returns zero gaps (spanning nothing at the edge) and `Bar` decides what to draw. Dragging it follows the same rule as the handle: the edge moves with the pointer, so the gap grows when it is dragged away from the anchor (later for a start gap, earlier for an end gap; coordinator ruling: this matches the user's reason for rejecting the outer end).
- Gap handles look like resize handles: the same vertical line as tall as the bar (the diamond for a milestone; `handleRect`, `ew-resize`, shown on hover), also for a zero gap. Full height at the user's request (2026-12-07), so the handles are easy to see and to hit. Why (user): the handles, and the round zero-gap knob before them, were too small and seemed hidden under the arrow heads. Handles lie in the bar layer, which is above the arrow layer, and after the gap bars in each bar's group, so a press on one starts the gap drag even where an arrow passes. Rejected: a round knob for zero gaps (a second look for the same handle).
- The gap bar's hover text says `Drag its handle to change the gap.` (coordinator ruling), since the handle now sits mid-gap, not at an end.
- A press or click on a gap bar or slack line is inert: no drag, no host `click` or `double_click`, no click popup (`HOVER_ONLY`); hovers still reach the host. Why: these marks only carry hover text, and a press on them moving the bar contradicts the handle. Rejected: letting the gap bar body drag the gap too (a large target that hides the bar move).
- A gap drag shows the bar with the offset of a move only while the accepted preview puts the dragged edge where the step asked (`edgeLanded`); otherwise (another limit sets the edge, or a forward-scheduled entry's deadline gap in `end.latest`) the bar is shown where the preview draws it, so it never appears to move when the drop will not move it. A gap edit is not refused for its edge landing elsewhere, because the spec lets the gap grow toward another limit. While the bar follows, each gap bar follows the offset of its side, so between snap points (magnetic) and in the rubber band its outer end moves by the shown offset. Why: simple; the preview at each snap point keeps the outer end. Rejected: refusing such steps (the gap could not grow toward the other limit).

### Progress handle inset

The progress handle moves over the bar less `PROGRESS_HANDLE_INSET` px on each side: half the resize handle's width, the progress handle's radius and 1 px, so at 0 % and 100 % it sits just inside the resize handles and never covers them (user, 2026-12-07: at 0 % and 100 % it covered them). Points left open:

- Only the handle's range shrinks; the progress fill still spans the whole bar, and the handle sits at the fill's end mapped linearly from the bar onto the narrower range (`Bar#progressHandleX`). Why: the fill keeps meaning "this much done" against the bar and its unavailable time; mapping the fill's end keeps handle and fill in step, also across gaps between ScheduledSlots, where progress is not linear in px. Rejected: shrinking the fill too (a 0 % bar would show a sliver of nothing and a 100 % bar would look unfinished); mapping progress linearly onto the range (the handle would leave the fill's end on bars with gaps).
- A drag moves the fill's end `Bars#progressHandleScale` px per pointer px, so the handle follows the pointer and its range maps to 0-100 %; a pointer on a resize handle is past the range and clamps to 0 % or 100 %.
- The inset is the same on every bar, so the handle's range shrinks with the bar (the drag gets more sensitive); a bar no wider than two insets (14 px) cannot hold three handles apart and hides the progress handle (`visibility: hidden`, so it takes no presses). Why: the user ruled the handles must never overlap; any smaller inset would overlap a resize handle. Rejected: no inset on narrow bars (overlaps); a minimum range below which the handle hides (an extra threshold without a user need).
- The fill's end is kept within the bar before mapping, so in a progress drag's rubber band the handle stops at the end of its range instead of crossing the resize handle.

### Slack lines

Drawn by `Bar#drawSlack` from the pure `slackLines` (`src/render/slack.js`). Points the spec leaves open:

- A line's length is what `slackOf`'s duration covers from the bar edge, measured in available time (`shiftInAvailableTime`, passed to `slackLines` as `shift`, elapsed time by default), then placed from the outer gap end on its side (`gapEnds` of `gapBars`). Why: the line and the label then come from one estimate; the window's latest end, which the line used before, could disagree with the label. Rejected: converting the duration as elapsed time (a line over a weekend would read too short).
- A side with slack ≤ 0 or none has no line; `critical` still comes from `isCritical(slack.after)`.
- Each line group follows the shown offset of its side, like gap bars, so the former `.schedule-marks` transform is gone; the late shade still follows the end.
- While a drag previews an entry (every entry in the preview, the dragged one included), its slack lines are not drawn, and they return when the preview ends or the change redraws the bar (user report, 2026-12-07: a growing gap grew the slack line). Why: slack comes from the State while the edges come from the preview, and `slackOf` is not computed per step. Rejected: drawing the preview's slack (one `slackOf` per step and entry).
- Late shade lag (plan 1) stays: `lateOf` still decides the shade from the entry's window and `missedLatestOf`, not from the shown end. Why: deciding it from the shown px end needs px-to-instant conversion and a redraw per drag frame, beyond this task.

### Edge arrows

`arrows: 'edges'` (default) draws one arrow per anchor limit (`Core#anchorLimits`, inner PlannedSlot edges included); `'entries'` keeps one arrow per anchor pair. Points the spec leaves open:

- Every arrow runs from the anchored edge to the limited edge and leaves to the right. An `earliest` arrow enters from the left (it turns down, then right); a `latest` one enters from the right (it goes right, turns down past both ends, then left). All arrows are solid; only `latest` ones carry a class (`latest`). Why: the head always marks the limited edge, and the side it enters from tells a lower limit from a deadline without dashes (user, 2026-12-07). Rejected: dashed `latest` arrows drawn from the limited edge (they entered the anchored bar from inside).
- The limited end is the outer end of the anchor's gap bar when it has one (read from `Bar#gaps`, the rest gap bars, matched by anchor key, side and list rather than object identity because a preview replaces the limit objects, plus the shown offset of its side), else the edge. The anchored end is the plain edge, never its own gap bar. An inner PlannedSlot edge has no offset of its own: it keeps its proportional place in the shown span (exact for moves and resizes). A milestone's ends are its diamond's tips.
- Routing: leave and enter horizontally with arcs of `arrow_curve`; a target right of the source by at least two curves gets an S-curve whose vertical run is `padding` right of the source (or midway); any other target (left of the source, as start-to-start often is) gets a loop out to the right, to the row gap, back left to `padding` left of the target, and in. Why: today's routing, but starting at the edge instead of the bar's underside. Rejected: leaving a start edge leftwards (loops would cross the bar's own row more often).
- Group limits keep today's entry arrows in both modes (a group's bar has no meaningful per-edge anchors); an anchor to a group's edge draws an edge arrow like any other.
- An arrow's hover text is the gap bar's sentence (`limitHint` in `gaps.js`, shared, so they cannot drift): `Content starts at least 1d after end of Design.`, `Content ends at least 1d before start of Launch.`; only a `latest` limit with an `after` anchor, which the mandated texts do not cover, reads `at most 1d after ...`. Why: one builder, the mandated wording. Rejected: a separate `no later than` sentence for `latest` arrows (two builders and a departure from the mandated text).
- Layering needed no change: the arrow layer already lies below the bar layer, which holds the handles.

### Gaps are the user's, slack is everyone's

A gap is set on purpose (5 minutes to prepare, a day for the paint to dry); slack is free time any drag or upstream change may use. So a drag uses slack and never writes a gap; gaps change through their own handles (the `gap` edit) or, as an opt-in, through `move_writes: 'gap'`.

- A drop writes a placement, not a limit (pulled forward from "preference offsets" in project 3, see "Placement inside the slack"). Why: a limit would narrow the slack and make the bar late once its anchors move.
- Drags add no limit. Accepted consequences: a `start: { at }` entry moved later is granted and late (stepping refuses it, so a drag stops at the limit); an entry whose anchor does not resolve cannot be dragged until the anchor is fixed; an entry cannot be dragged earlier than its earliest allowed start.
- Rejected: a drag rewriting the gap under the default rule (silently changes what the user set); a fixed date written on every drop (the bar would stop following its anchors).

### Drag stops come from the Scheduler

A drag asks the Scheduler where it must stop, one snap step at a time (`Core#preview`, `Drags step through the preview`), instead of reading precomputed slack. Why: exact slack under "the others stay where they are unless pushed" needed special rules (lockstep, groups, per-edge resize stops) and still approximated; the Scheduler already knows the answer and a drag can never make an edge late or create a conflict that way.

- Displayed slack is an estimate without guarantee (see "Slack before and after are estimates"). Why: it is judged by feel; drags stop exactly whatever it says. It may overstate across unavailable time and where followers move earlier with the bar. Rejected: a safe understating estimate (too complex for now).
- Rejected: exact slack; bisection on the drag distance (lateness is not monotone in it, so every step is checked); checking every step on every pointer move (a 10-step jump at 300 entries blocks for about 0.5 s, one schedule is 47 ms); incremental scheduling for now (about 2-4x faster for moves, a guess, and none for resizes; it can speed `Core#preview` up later without changing the stepping).
- A step is refused for a new `late` or `conflict` (a bar already late that gets later does not stop the drag) or when the dragged edge lands elsewhere than asked; the refusal names the cause.

### Slack on both sides, never drawn by arrows

Slack is drawn as a dotted line on each side of the bar, in the entry's row, and arrows connect edges only. Why: arrows that drew slack, or slack drawn as part of the arrows, were confusing. Rejected: routing arrows around slack lines in staircases; arrows may overlap slack lines piecewise.

### Offsets as arrow sections

An offset is drawn on its dependency's arrow: the arrow keeps its route and ends at the anchor's x, level with the limited bar's middle; the offset section runs from there to the bound at its real span (tick at the anchor, label, arrowhead at the bound), and a dotted line runs on to the edge. An inward offset enters below the bar, because its section would cross the bar. Several arrows into one edge spread over the bar's height (inward ones in lanes below), the order chosen so they do not cross. The offset handle sits on the arrowhead at the bound, since dragging the bound is what changes the offset. Arrowhead tips keep 3px from what they point at.

Picked by the user from mockups (2026-12-08). Rejected: a vertical drop from the anchor (made a set offset look exactly like the arrow); the section outside the edge on the entering side (wrong for inward offsets, e.g. B starts 2d before A ends); every arrow below the bar in lanes with slack lines at the bar's centre (B′); arrows leaving on lanes below the anchor and entering above the target, and the reverse (both built and looked at: lanes crowd the rows, every arrow needs a turn into its lane, snakes cut through the anchor's bar); the handle in the middle of the section.

### Offset drags move the bound

An offset drag starts at the bound and reads the pointer as the bound: `offsetAt` is the offset from the anchor to the pointer. The handle sits on the arrowhead at the bound, so the drag moves what the user grabbed. Replaces the offset-bar rule (pointer read as the limited edge; the bar's outer end or the edge held still, depending on whether the offset set the edge): with a late or placed edge, the bound and the edge differ, and a drag to the left grew the offset (user report, 2026-12-08).

### Limit mode as a toggle

The limit mode is toggled with `L` (Escape leaves it) in the chart the pointer entered last; holding Shift still turns it on for as long as it is held. While it is on, what it does not edit (bars, progress, labels) is toned down to 35 % grey, and the resize and progress handles hide. A time handle without a time of its own is drawn at 30 %. A double-click removes a limit: on a set time handle its own times (`untime`), on an offset section or its handle the whole dependency (`undepend`); hovering either thickens it in amber, with a hover text saying what a double-click does. Picked by the user from mockups (2026-12-08: a1, k2, d2, b1). Rejected: tapping Shift to toggle (accidental taps while typing or scrolling sideways), a "Limits" button, a tinted background or ghost (dashed) bars as the mode's sign, red on hover for deletion, outlined, dashed or half-height undefined handles.

Decided by the user (2026-12-08): a double-click on an offset section removes the whole dependency, not only its offset; a press on a bar body in the toggled mode still starts a `time-both` drag. Removing an entry's only limit was allowed at first; now refused where it leaves the entry unplaceable (see "Removing a limit never leaves an entry unplaceable"). Rejected: setting the offset to 0 on a double-click (a second gesture for what an offset drag does), unmovable bars in the toggled mode.

### Where a time handle stands

A task's time handle stands at its own time (`ownTimeOf`, the time that counts in the list a time edit writes), else at its bar's edge, following the bar. A milestone's handles are its earliest and its latest, half its diamond out from their time (at the tips when at the diamond), so the two at one instant stay apart; a drag of either is measured from its time, not from the tip. Decided by the user (2026-12-09).

- Why: a handle is the entry's own limit. Without one it has no time to show, so it follows the edge it would write; what other entries pass back is shown by the slack lines, the red arrows and the pushed-late label. A set handle stays where it was dropped even when a tighter limit binds; the slack and red marks say that it does not bind. Measured from a tip, a milestone's end handle landed a quarter day later than its start handle and snapped to the next day.
- Rejected: an unset handle at the outer end of the slack line or, without slack, where the negative slack leaves the edge (mixed limits of other entries into the entry's own: Draft's unset end handle sat inside its bar, at the latest end Proof leaves it); a set handle at the binding limit (hid the own time); milestone handles at the slack ends (the start handle jumped back to the end of the entry before after a drag); both milestone handles for one time (see "The `time` edit"); a hint on a set time that does not bind (the slack and red marks suffice).
- Checked by the user (2026-12-09): unset handles at an edge many arrows leave are visible enough.

### The critical highlight shows its limit

A critical task is shaded red from the edge whose own `latest` limit leaves it no slack after, fading out by the middle, its outline faded the same way (`criticalLimitsOf`). The dependency that sets it is marked on its arrow: the offset section fades from the arrow's colour at the anchor to red at the tip; an arrow without a section turns red over its last 20px. A milestone keeps the red outline. Picked by the user from mockups (2026-12-08: c4). Rejected: the whole outline red (says nothing about the limit), the gradient without outline, a glowing edge, marking the anchor instead of the arrow, the whole arrow fading from its root.

A task critical through an entry it pushes is not shaded: the `earliest` dependency arrows on its critical path are red throughout (`criticalDependenciesOf`: those it pushes through on a way to a `latest` limit with no total slack; a limit that moves along with the pusher, like Translate's "2d after end of Draft", leaves the pusher its slack). When the pushed entry is late, the pusher names it right of its bar, above where the arrows leave it (`Proof 1d late`, the one it pushes furthest). Picked by the user from mockups (2026-12-09: B and C crossed). Rejected: the end shade on the pusher (reads as a limit of its own), a red origin only (the arrows out of an entry share their exit and trunk, so it names no arrow), the label inside the bar (covers the name). Red arrows are drawn after the others, so a shared trunk shows red.

### Terminals and wiring drags

Dependencies are created, rewired and removed by dragging rings, the terminals, in the limit mode only; outside it the chart looks as before. Picked by the user from mockups (2026-12-09: E1, A1, W2), then: shown always in the limit mode, not only on hover, in the handle colour (amber).

- Edge terminals 13px outside each bar edge at mid height, clear of the offset handles on the arrowheads; arrow terminals on the route, 6px from the tail and 14px before the arrowhead. None on groups.
- From an edge terminal the grabbed edge is the tail (the drag starts at the edge that decides, spec "Drag on a terminal: wire"); from an arrow terminal that end moves and the other stays; off the bars removes the dependency.
- Feedback while dragging: a dashed band from the tail to the head with the moving end at the pointer, the target ring blue (`--g-wiring-color`, apart from the amber of what can be grabbed), a label with the limit the drop writes or the refusal in red, the preview of what moves. Why a label: the type (list and side) comes from the pair of edges and is not visible otherwise.
- Targets are hit-tested against the bars as they stood at the press, the nearer edge of the bar in the pointer's row. Why: the preview moved the target bar from under the pointer, so the target flipped back and forth.
- Open (doc/dev/issues.md, "Terminals and wiring handles"): head and edge terminals overlap at mid height and tail terminals stack where arrows share a tail.
- Rejected: terminals on hover only (user: always in the limit mode); wiring as a plain drag outside the limit mode (the first draft; user: everything that edits limits lives in the limit mode); a mod-drag on the head terminal for the offset (the offset handle on the arrowhead does it).

### Slack lines stay at rest while a bar is dragged

During a move, resize or progress drag the slack lines stay where they were drawn at rest (user, 2026-12-08): the window does not move with the bar. A `time` preview (`time-both`) still hides them, since it moves the window with the bar.

### Bar height from the label

The default `bar_height` is 22: the bar label (Helvetica 13px) measures 15px in the demo, plus about 3.5px above and below (user, 2026-12-08: the text is the limiting factor; 30 before).

### Limit drags keep the bars still

While a time or offset handle is dragged, no bar moves: the handle follows the pointer, an offset drag redraws its arrow's section to the pointer with the snapped offset as label, and the edit applies on release. In limit mode only limits move, and they are vertical marks (user, 2026-12-08); previewing the bars made the limited bar pop aside and back during an offset drag. A Shift-drag of a whole bar (`time-both`) still moves the bar.
