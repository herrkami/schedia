# Decisions

Each entry: the decision, why, and what was rejected. Newest concerns go at the end of their section.

## Time

### Temporal everywhere; `Instant` and `Duration` internally

All times are `Temporal.Instant`, all intervals `Temporal.Duration`. Time zones and calendars apply only at the edges (parsing input, formatting labels).

- Why: `Date` arithmetic hides day-based assumptions and time-zone errors; Temporal makes arbitrary scales (centuries to microseconds) and zone handling explicit.
- Rejected: keeping `Date` and replacing day-based math with millisecond math. Fixes precision, keeps the zone and calendar pitfalls.

### Always use `temporal-polyfill`

`src/temporal_utils.js` imports `Temporal` from `temporal-polyfill` and re-exports it; no other module imports Temporal directly.

- Why: as of 2026-12, Firefox (139+) and Chromium (144+) ship Temporal natively, but stable Safari, and therefore every iOS browser, does not. One implementation everywhere avoids behaviour differences.
- Rejected: `@js-temporal/polyfill` (the reference polyfill; larger). Native-with-fallback (`globalThis.Temporal ?? polyfill`): two implementations in the field.
- Revisit when stable Safari ships Temporal; the switch is the one import in `temporal_utils.js`.

### Short duration format alongside ISO 8601

Durations accept `1d`, `2h`, `30min`, … as well as ISO 8601 (`P1D`).

- Why: readable in options and task specs.

### An explicit end at midnight is inclusive; a computed end is exact

`end: '2026-03-06'` means "through March 6" (stored as `2026-03-07T00:00Z`). `start + duration` is stored as computed, so `start: '2026-03-02', duration: '6d'` and `end: '2026-03-07'` are the same task.

- Why: people write end dates inclusively; durations are lengths, and adding a day to them made `'6d'` last seven days.
- Known gap: an explicit `T00:00` end, a `Date` or an `Instant` at midnight is inclusive too, because the rule tests the parsed time, not the input form.
- Rejected: exclusive date-only ends (unintuitive in task specs).

## Structure

### Gantt / Tasks / Scheduler / Chart split

Gantt orchestrates and owns the public API; Tasks holds data; Scheduler owns temporal logic; Chart owns DOM and rendering. Details in [architecture.md](architecture.md).

- Why: the original monolithic `index.js` (1400+ lines) mixed pixel and time math, and `Bar` contained scheduling logic (`date_changed()`), so neither side could change alone.
- Why bottom-up, one module at a time: the library stayed working after every step.

### Viewport is the coordinate authority

All time↔pixel conversion goes through Viewport (`dateToX`, `xToDate`). Positions are computed on demand.

- Why: enables zoom, pan, and buffered rendering without a precomputed date list.
- Rejected: the precomputed `grid.dates[]` array, which forced a full regeneration on every view change.

### Grid step ≠ snap

Grid step is the visual rhythm (a line per day); snap is the interaction quantum (drag to hours). Grid step belongs to Chart/Grid, snap to Scheduler.

- Why: a Week view that snaps to days must be possible.

### Temporal predicates in Gantt

`isIgnored(instant)`, `isHighlighted(instant)` (and future categories such as deadlines or phase markers) belong in Gantt.

- Why: Scheduler needs `isIgnored` for durations, Chart needs both for rendering; Gantt is their common owner.
- Status: superseded by time sets (see the open proposal below); not implemented, Grid reads `gantt.config.ignored_function` directly.

### Event handlers live in their components and receive the Gantt instance

E.g. bar drag is handled in Bars, which calls `gantt.chart.viewport` and `gantt.scheduler`.

- Why: the component tree is the interface.
- Rejected: dedicated context objects passed to handlers.

### Bar is purely visual; Scheduler mutates tasks

Bar reads positions from Viewport and never changes task data. Scheduler methods take `Task` objects, not `Bar` objects.

- Why: keeps temporal logic testable without the DOM.

### One `bounds` option replaces view-mode padding

`bounds: { min, max }` accepts absolute dates or offsets relative to the task extent (`'-2d'`, `'+5d'`); `null` means unlimited.

- Rejected: separate `padding` (per view mode) and `bounds` (viewport) options describing the same thing.

## Scrolling and rendering

### Fixed-width SVG with native scrolling

The SVG is `2 × svgCenterPx` wide; the floored earliest task start sits at `svgCenterPx`. The browser's native `overflow: auto` scrolling is untouched.

- Why: native scroll gives momentum, scrollbars and accessibility for free; growing the SVG during a scroll caused content jumps.
- Rejected: `viewBox` manipulation with wheel interception (reimplements scrolling). Extending the SVG when nearing an edge (jumps, unbounded DOM).
- Known limit: the scrollable range is fixed in pixels, so in fine view modes (Hour) it spans only days.

### Buffered grid elements

Only grid elements that scale with timeline length (ticks, labels, holiday and ignored-region highlights) are buffer-managed. Viewport owns the policy (buffer range, margin, threshold), Chart orchestrates on scroll, Grid creates and removes elements on command. Elements are positioned absolutely via `dateToX`.

- Why: fixed memory regardless of zoom level and time range.
- Not buffered: background, rows, bars, arrows, current-date marker; their count does not grow with the time range.
- Rejected: full DOM rendering of the whole range (memory grew with zoom-in).

## Open proposal: entries with planned/scheduled slots, time sets and contexts

Not decided in detail; the direction is agreed. Built in four steps, each designed separately:

1. Restructure into spec layer, State, Planner, Scheduler and renderer with planned/scheduled as the interfaces; scheduler trivial. Design: [specs/2026-12-04-core-split-design.md](specs/2026-12-04-core-split-design.md).
2. Time sets; renderer highlights move onto them.
3. References and constraint propagation.
4. Contexts with capacity, and placement.

- **Temporal only inside.** Readable values (`'2d'`, date-only, inclusive `until` dates) are converted by the spec layer, in both directions; engines never see strings.
- **Entries with `planned` vs `scheduled` slots, split by writer.** An entry is one chart row. `planned` (user via Planner only): PlannedSlots with effort, `from` / `until`, constraints, preferences. `scheduled` (Scheduler only): ScheduledSlots (`start`, `end`), each pointing to its PlannedSlot. The renderer reads `scheduled` and turns drags into `planned` edits. An entry crossing unavailable time gets several ScheduledSlots; the renderer draws the gaps.
- **Spec** is the readable, JSON-safe form (`StateSpec`, `EntrySpec`) and mirrors the State; the spec layer converts it. No Frappe input format.
- **State** is everything the core knows (entries, `timeZone`, later contexts and time sets). Rejected: "Model" (it describes, it does not model; the rules are in Planner and Scheduler), `SpecState` (the spec is the State's readable snapshot, not its source), `Plan` / `Schedule` (clash with `planned` / `scheduled`).
- **`timeZone` is State-wide** (default UTC); *calendar* means only Temporal's calendar system, never availability.
- **Progress is a recorded fact**, neither planned nor scheduled; the scheduler places only the remaining effort.
- **`kind`**: `task`, `group` (spans its children via references, uses no capacity), `milestone`. Explicit, not inferred from zero effort.
- **Dependencies are references** in `from` / `until` (`'A.end'` in the spec); arrows are derived from them.
- **Time set**: a set of intervals, possibly recurring, in a time zone; `contains(t)`, `intervals(from, to)`, union / intersection / difference. Replaces per-day predicates (`isIgnored`, `isHighlighted`) at any resolution. Highlights are named time sets with a display role only.
- **Context**: `{ id, name, availability: TimeSet = always, capacity = ∞ }`. A project, a person and a room are all contexts; a task lists several (`contexts: [ids]`). Only finite capacity competes for time. Allowed time for a task = its window ∩ the availability of its contexts. The renderer may group rows by context or hatch a context's unavailable time.
- **Scheduler pipeline:** exact propagation (earliest / latest, slack, conflicts, critical path) → swappable policy (order choices) → fixed placement (fills effort into free capacity).
- **Planner** is the only writer of `planned`, as Scheduler is of `scheduled`: drags and API edits are requests it grants or rejects with a reason. A drag that contradicts a reference (B before A's end when B starts after A) is rejected.
- Dependents follow a later predecessor but stay put when it moves earlier (their own `from` still holds); `move_dependencies` is dropped. Options for Planner and Scheduler policies may come later.
- Deferred: `offset: 'auto'` between references (produced inconsistent results); capacity varying over time; nested contexts; Mermaid-like sections in the renderer.
- Rejected: one generic "timeslot" entity for tasks and availability (supply and demand share the interval shape, not their fields; they meet in time sets and in fixed appointments). Calling contexts "tracks" or "resources" (a project is not a resource; a person is not a track).
- Supersedes the three-layer task model (`constraints` / `overrides` / `state` with `pinned`); `Task._original` and `toSpec()` cover export until step 1.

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

## Testing

### Vitest, run in CI

Unit tests live in `test/` and run with Vitest. GitHub Actions runs lint, format check, tests and build on pushes to `master` and on pull requests. Action versions are pinned to exact tags.

- Why: Vitest reuses the Vite toolchain and runs the ES modules in `src/` without extra config.
- Rejected: `node:test` (needs a resolve hook for the extensionless imports in `src/`). Jest (separate transform setup for ES modules).
- Next: DOM tests (Viewport, Grid) via jsdom or Vitest browser mode, decided when the first one is written.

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
- Rejected: `@layer tempogatchi` (easy overrides, but host resets win).

### The renderer knows the chart, not the facade

`src/render/` components take the `Chart`; the `Chart` takes `{ core, options, config, emit }`. It imports only `src/time/` and `src/core/`. The facade keeps its event emitter private and hands the chart an `emit` callback; it also owns bar refreshes.

- Why: the renderer is testable and reusable without the facade, and host events leave through one callback.
- Bars no longer subscribe to core `change`. The facade calls `chart.refresh(changed)`, except while a `load` or a structural edit is followed by a full render, so bars are not moved twice (and never onto stale rows).
- Rejected: a `load` flag in the core's `change` payload (leaks a renderer concern into the core).
