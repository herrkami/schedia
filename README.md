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
- **Readable spec.** A chart is `{ timeZone?, timeSets?, availability?, entries: [...] }`. An entry has `id` (letters, digits, `_` and `-` only), `name`, `kind`, `effort` (length), `start` and `end` (each `{ earliest?, latest? }` or `{ at }`, a lock) and optionally `progress`. A task or milestone needs at least one limit on some edge (`missing-limit` otherwise).
- **Limits and gaps.** A limit is a time or an anchor to an edge of another entry, with a gap: `{ after: 'A.end', gap: '2d' }`, `{ before: 'M.start', gap: '1d' }`, or as strings `'A.end'`, `'2d after A.end'`, `'1d before M.start'`; a bare `'A'` is `'A.end'` after and `'A.start'` before. A gap is not negative and is calendar time unless it names a TimeSet (`gap: { duration: '1d', in: 'office' }`). `earliest` and `latest` take lists; the latest `earliest` and the earliest `latest` win.
- **Kinds.** `task` (default) needs an `effort`. A `milestone` has no effort and sits at its earliest start, else at its latest end. A `group` has no effort, needs limits on both edges, and spans exactly from one to the other (usually locks on its children, `start: { at: 'A.start' }, end: { at: 'C.end' }`); ending before it starts is `empty-group`.
- **As early or as late as possible.** An entry with an earliest limit is scheduled as early as possible; one with only a latest end is scheduled as late as possible, ending there.
- **Windows and slack.** From all limits, every edge gets a window: the earliest and latest instant it can take. Slack is how far an entry can move inside it: `later` is drawn as a dashed line after the bar, labelled `+2d slack`; an entry with no `later` slack is critical (outlined). The part of a bar after a latest limit is late: shaded, labelled (`1d late`), with a line at the limit that names what sets it (`by 2d after end of Draft`, `for C`). Hover text on each mark says what it means and what to do. A missed own latest limit is a `late` problem; limits that cannot all hold are a `conflict` problem: earliest limits win and the entry holding the latest limit is late.
- **Exclusive ends.** An end is an instant like any other time: `end: { latest: '2026-03-06' }` is the start of March 6; use `'2026-03-07'` to cover March 6.
- **Dependents follow.** An entry with `start: { earliest: ['2026-03-07', 'A.end'] }` starts at the latest of its limits: it moves later when A ends later, and returns to its own date when A moves back. Dragging a bar sends an edit that is granted or rejected; see the `change` and `reject` events. Dragging an entry without an earliest start moves its latest end; milestones can be moved, not resized; groups follow their children and cannot be dragged.
- **Readable durations.** Efforts and snap durations accept a short format (`'3h'`, `'6d'`, `'1d 2h'`) or ISO 8601 (`'PT3H'`).
- **Flexible time scales.** Built-in views from Hour to Year; custom view modes can go down to milliseconds.
- **Time sets.** `timeSets` in the chart spec names sets of time: `weekly` patterns (`{ weekly: { sat: [['00:00', '24:00']] } }`), `intervals` lists (`[start, end]` pairs, end exclusive) and `union`, `intersection` and `difference` of other sets (a named id, `'always'`, `'never'` or an inline set).
- **Availability.** `availability` is one TimeSet reference (an id, `'always'`, `'never'` or an inline TimeSet spec; default `'always'`) in which effort may be scheduled. `weekly` and `intervals` take an optional `timeZone`, default the chart's. An effort is exact available time: a task crosses unavailable time in several parts, drawn with shaded gaps, and unavailable time is shaded in the grid. Progress is a share of the effort. Resizing a bar counts available time only.
- **Now and progress.** Progress is set by hand. Nothing moves to now: remaining effort that lies before now is overdue effort, shaded in the bar (`2d overdue`) and reported as the problem `overdue-effort`. Now is the clock unless the option `now` sets it (an Instant or a time string; `null` is the clock; an unparseable value is the problem `invalid-option`). A line marks now; the chart does not reschedule as time passes until the next edit or load. An entry's parts (`planned: [...]`) are scheduled one after another.
- **Highlights.** The option `highlights: [{ timeSet, color, label? }]` shades time sets of the spec in the grid; the `label` shows on hover.
- **Interactive dragging.** Drag and resize bars and edit progress, snapped to calendar-aligned steps. A drag stops at its earliest anchor, a limit line names it, and dependents and new lateness are drawn while you drag; release sends one edit. Arrows are drawn from anchors.
- **Drag feel.** Dragged bars are pulled magnetically toward snap points (`drag_snap: 'magnetic'`, or `'step'` to show the snapped position), resist with a rubber band when the drag is stopped (`drag_rubber`), settle with a spring on release and glide when a drag moves other bars (`glide`, no effect with `drag_snap: 'step'`). `prefers-reduced-motion: reduce` means `drag_snap: 'step'` and no glide. Dragging near the left or right side of the chart scrolls the chart, and scrollbars are hidden unless `scrollbars: true`.
- **Arrows.** `arrows: 'edges'` (default) draws one arrow per anchor limit, edge to edge (dashed for `latest` limits); `'entries'` draws one per dependent entry.
- **Scroll range.** The chart scrolls at least a viewport beyond all entries, now and `bounds`. `bounds` restricts the drawn timeline to absolute dates or to offsets around the tasks (`{ min: '-2d', max: '+5d' }`).
- **Light and dark themes.** The chart follows the page's `color-scheme`; a `dark` or `light` class on the wrapper element forces one. Colors are `--g-*` CSS custom properties you can override.

## Planned

Step 4 (contexts with capacity, and scheduling) is paused: the missing features should come from using the chart.

- Time scales from centuries down to microseconds.
- Per-task and per-resource availability (contexts with capacity), and a working-day effort unit.
- A scheduler for tasks competing for limited capacity.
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
            start: { earliest: '2026-03-02' },
            end: { latest: '2026-03-07' },
            effort: '5d',
            progress: 40,
        },
        {
            id: 'content',
            name: 'Write new content',
            start: { earliest: ['2026-03-07', 'design.end'] },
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
