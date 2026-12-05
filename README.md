<div align="center">
    <h1>tempogatchi</h1>

**A light-weight Gantt library for Temporal.**

</div>

> [!WARNING]
> **Work in progress.** tempogatchi is under active development. It is not published on npm yet, and its API changes without notice.

## What it is

tempogatchi is a JavaScript library for beautiful, highly customizable Gantt charts, rendered as SVG. It started as a fork of the excellent [Frappe Gantt](https://github.com/frappe/gantt) and has since moved far away from it: all time handling is built on [Temporal](https://tc39.es/proposal-temporal/docs/) instead of `Date`, which makes working with time zones, calendars and arbitrary time scales precise and predictable.

## Works today

- **Temporal throughout.** Internally, every point in time is a `Temporal.Instant` and every duration a `Temporal.Duration`. Times in the spec accept `Temporal` objects and ISO strings (a date or a date-time), interpreted in the chart's `timeZone` (default UTC).
- **Readable spec.** A chart is `{ timeZone?, timeSets?, availability?, entries: [...] }`. An entry has `id` (letters, digits, `_` and `-` only), `name`, `kind`, `from` (earliest start), `until` (latest end), `effort` (length) and optionally `progress`. A task or milestone needs at least one `from` or `until` bound (`missing-bound` otherwise).
- **References with offsets.** A bound is a time or a reference to another entry: `<id>[.start|.end][ (+|-) <duration>]`, e.g. `'A.end'`, `'A.end + 2d'`, `'M.start - 1d'`; a bare `'A'` is `'A.end'`. Blanks around the sign are required (`'A-2d'` is the id `A-2d`). An offset is elapsed time (`1d` is 24 h, also across a weekend). `from` and `until` take lists; the latest `from` and the earliest `until` win.
- **Kinds.** `task` (default) needs an `effort`. A `milestone` has no effort and sits at its `from`, else at its `until`. A `group` has no effort, needs both a `from` and an `until`, and spans exactly from one to the other (usually references to its children, `from: 'A.start', until: 'C.end'`); ending before it starts is `empty-group`.
- **As early or as late as possible.** A task with a `from` is placed as early as possible; a task with only an `until` is placed as late as possible, ending there, and moves earlier when a dependent needs it.
- **Slack.** Every entry gets a latest end (its own `until` and what its dependents need) and a slack: the available time it can start later without missing an `until`, its own or a dependent's. Slack is drawn as a line after the bar; entries with zero or negative slack are critical (outlined), and the part of a bar after its latest end is shaded as overdue. Missing an own `until` is a `late` problem naming the bound.
- **Exclusive `until`.** An `until` is an instant like any other time: `until: '2026-03-06'` is the start of March 6; use `'2026-03-07'` to cover March 6.
- **Dependents follow.** An entry with `from: ['2026-03-07', 'A.end']` starts at the latest of its bounds: it moves later when A ends later, and returns to its own date when A moves back. Dragging a bar sends an edit that is granted or rejected; see the `change` and `reject` events. Dragging an entry without `from` moves its `until`; milestones can be moved, not resized; groups follow their children and cannot be dragged.
- **Readable durations.** Efforts and snap durations accept a short format (`'3h'`, `'6d'`, `'1d 2h'`) or ISO 8601 (`'PT3H'`).
- **Flexible time scales.** Built-in views from Hour to Year; custom view modes can go down to milliseconds.
- **Time sets.** `timeSets` in the chart spec names sets of time: `weekly` patterns (`{ weekly: { sat: [['00:00', '24:00']] } }`), `intervals` lists (`[start, end]` pairs, end exclusive) and `union`, `intersection` and `difference` of other sets (a named id, `'always'`, `'never'` or an inline set).
- **Availability.** `availability` is one TimeSet reference (an id, `'always'`, `'never'` or an inline TimeSet spec; default `'always'`) in which effort may be placed. `weekly` and `intervals` take an optional `timeZone`, default the chart's. An effort is exact available time: a task crosses unavailable time in several parts, drawn with shaded gaps, and unavailable time is shaded in the grid. Progress is a share of the effort. Resizing a bar counts available time only.
- **Highlights.** The option `highlights: [{ timeSet, color, label? }]` shades time sets of the spec in the grid; the `label` shows on hover.
- **Interaction.** Drag and resize bars, edit progress, snap to calendar-aligned steps. Arrows are drawn from references.
- **Scroll limits.** `bounds` restricts the timeline to absolute dates or to offsets around the tasks (`{ min: '-2d', max: '+5d' }`).
- **Light and dark themes.** The chart follows the page's `color-scheme`; a `dark` or `light` class on the wrapper element forces one. Colors are `--g-*` CSS custom properties you can override.

## Planned

- Time scales from centuries down to microseconds.
- Per-task and per-resource availability (contexts with capacity), and a working-day effort unit.
- A scheduler that places tasks competing for limited capacity.
- Explicit time zone and calendar handling.

## Try it

```bash
pnpm i
pnpm dev    # rebuilds dist/ on change
pnpm host   # serves the demo at http://localhost:5173
```

The demo is [index.html](index.html). A minimal chart:

```html
<link rel="stylesheet" href="dist/tempogatchi.css" />
<div id="gantt"></div>
<script type="module">
    import Gantt from './src/index.js';

    const entries = [
        {
            id: 'design',
            name: 'Redesign website',
            from: '2026-03-02',
            until: '2026-03-07',
            effort: '5d',
            progress: 40,
        },
        {
            id: 'content',
            name: 'Write new content',
            from: ['2026-03-07', 'design.end'],
            effort: '6d',
        },
    ];

    const gantt = new Gantt('#gantt', { entries }, { view_mode: 'Day' });

    gantt.on('change', ({ changed, problems }) =>
        console.log([...changed], problems),
    );
    gantt.on('reject', ({ rejection }) => console.warn(rejection.message));
</script>
```

## Configuration and internals

- Options and view modes, with their defaults: [src/render/view_modes.js](src/render/view_modes.js)
- Architecture: [doc/dev/architecture.md](doc/dev/architecture.md)
- Design decisions: [doc/dev/decisions.md](doc/dev/decisions.md)

## License

[MIT](license.txt). Based on [Frappe Gantt](https://github.com/frappe/gantt) by Frappe Technologies.
