<div align="center">
    <h1>tempogatchi</h1>

**A light-weight Gantt library for Temporal.**

</div>

> [!WARNING]
> **Work in progress.** tempogatchi is under active development. It is not published on npm yet, and its API changes without notice.

## What it is

tempogatchi is a JavaScript library for beautiful, highly customizable Gantt charts, rendered as SVG. It started as a fork of the excellent [Frappe Gantt](https://github.com/frappe/gantt) and has since moved far away from it: all time handling is built on [Temporal](https://tc39.es/proposal-temporal/docs/) instead of `Date`, which makes working with time zones, calendars and arbitrary time scales precise and predictable.

## Works today

- **Temporal throughout.** Internally, every point in time is a `Temporal.Instant` and every interval a `Temporal.Duration`. Times in the spec accept `Temporal` objects and ISO strings (a date or a date-time), interpreted in the chart's `timeZone` (default UTC).
- **Readable spec.** A chart is `{ timeZone?, entries: [...] }`. An entry has `id`, `name`, `from` (start), `effort` (length) and optionally `until` (deadline) and `progress`. `from` and `until` can also be lists mixing times and references to another entry (`'A.end'`, `'A.start'`); `from` needs at least one fixed time.
- **Exclusive `until`.** An `until` is an instant like any other time: `until: '2026-03-06'` is the start of March 6; use `'2026-03-07'` to cover March 6.
- **Dependents follow.** An entry with `from: ['2026-03-07', 'A.end']` starts at the latest of its bounds: it moves later when A ends later, and returns to its own date when A moves back. Dragging a bar sends an edit that is granted or rejected; see the `change` and `reject` events.
- **Readable durations.** Efforts and snap intervals accept a short format (`'3h'`, `'6d'`, `'1d 2h'`) or ISO 8601 (`'PT3H'`).
- **Flexible time scales.** Built-in views from Hour to Year; custom view modes can go down to milliseconds.
- **Highlighted and ignored periods.** Weekends and holidays are highlighted; ignored dates are hatched out.
- **Interaction.** Drag and resize bars, edit progress, snap to calendar-aligned intervals. Dependency arrows are drawn from references.
- **Scroll limits.** `bounds` restricts the timeline to absolute dates or to offsets around the tasks (`{ min: '-2d', max: '+5d' }`).
- **Light and dark themes.** The chart follows the page's `color-scheme`; a `dark` or `light` class on the wrapper element forces one. Colors are `--g-*` CSS custom properties you can override.

## Planned

- Time scales from centuries down to microseconds.
- Time categories (working hours, weekends, holidays, …) with per-task rules: a task can pause over the weekend, or move to the next day if it no longer fits into today's working hours.
- A scheduler that arranges consecutive tasks to meet deadlines.
- Explicit time zone and calendar handling.

## Try it

```bash
pnpm i
pnpm dev    # rebuilds dist/ on change
pnpm host   # serves the demo at http://localhost:5173
```

The demo is [index.html](index.html). A minimal chart:

```html
<link rel="stylesheet" href="dist/frappe-gantt.css" />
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
