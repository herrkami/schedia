<div align="center">
    <h1>Schedia</h1>

**Gantt charts that take time seriously.**

</div>

> [!WARNING]
> **Work in progress.** Schedia is under active development. It is not published on npm yet, and its API changes without notice.

## What it is

Schedia is a JavaScript library that draws Gantt charts in SVG, and it takes time seriously. Every moment and every duration is a [Temporal](https://tc39.es/proposal-temporal/docs/) value rather than a `Date`, so time zones, calendars and time scales of any size are handled exactly, not approximately. It began as a fork of the excellent [Frappe Gantt](https://github.com/frappe/gantt) and has since grown into a library of its own.

### The name

A σχεδία (*schedía*) is a raft: logs or planks lashed together, like the one Odysseus builds to leave Calypso's island. The word is kin to σχέδιος, "offhand, improvised", and the old lexicon describes the raft as "made off-hand". Modern Greek has turned the word family around: σχέδιο now means a plan or a design, and its plural, σχέδια (*schédia*), differs from the raft only in where the stress falls.

Schedia keeps both meanings. You lay out a plan with its deadlines and dependencies; within the limits they set, it invites you to improvise.

## Works today

### Describing a plan

A chart is a plain object, `{ timeZone?, timeSets?, availability?, entries: [...] }`. Inside, every point in time is a `Temporal.Instant` and every duration a `Temporal.Duration`; the spec itself accepts `Temporal` objects as well as ISO strings, either a date or a date-time, read in the chart's `timeZone` (UTC unless set).

Each entry has an `id` (letters, digits, `_` and `-`), a `name`, a `kind`, an `effort`, a `start` and an `end`, and optionally its `progress`. An edge is either a window, `{ earliest?, latest? }`, or a lock, `{ at }`. There are three kinds:

- A **task**, the default, needs an `effort`.
- A **milestone** has none; it sits at its earliest start, or failing that at its latest end.
- A **group** has no effort either. It needs limits on both edges and spans exactly from one to the other, usually by locking onto its children: `start: { at: 'A.start' }, end: { at: 'C.end' }`. A group that would end before it starts is an `empty-group` problem.

A task or milestone needs at least one limit on some edge, or it reports `missing-limit`.

### Limits, dependencies and offsets

A limit is either a time or a dependency on an edge of another entry, with an offset: `{ after: 'A.end', offset: '2d' }` or `{ before: 'M.start', offset: '1d' }`. The same can be written as strings, `'A.end'`, `'2d after A.end'` or `'1d before M.start'`; a bare `'A'` means `'A.end'` when it comes after and `'A.start'` when it comes before. Offsets are never negative and count calendar time, unless they name a TimeSet: `offset: { duration: '1d', in: 'office' }`.

`earliest` and `latest` take lists, and the strictest wins: the latest of the earliest limits, the earliest of the latest. An entry with an earliest limit is scheduled as early as it may go; one with only a latest end is scheduled as late as it may go, ending there. An entry's parts (`planned: [...]`) follow one another.

### Reading the schedule

From all its limits, every edge gets a window: the earliest and the latest instant it can take. Slack is what lies between. Schedia estimates how far a drag could move an entry before it reaches its earliest allowed start or makes an edge late, and draws that as a dotted line on either side of the bar, labelled `1d`. An entry with no slack after it is critical and is outlined.

Whatever part of a bar runs past a latest limit is late. It is shaded and labelled `1d late`, and a line at the limit says what set it: `by 2d after end of Draft`, `for C`. Every mark explains itself on hover, with what it means and what to do about it. A missed latest limit of the entry's own is a `late` problem. When limits cannot all hold, the result is a `conflict`: earliest limits win, and the entry that holds the latest limit is late. With `conflicts: 'flag'` an entry's own times win instead, and a dependency that contradicts them gives way (`dropped-dependency`).

Progress is set by hand, and nothing is pulled towards the present. Remaining effort that lies before now is overdue: shaded in the bar (`2d overdue`) and reported as `overdue-effort`. Now is the clock, unless the option `now` names an Instant or a time string (`null` is the clock again; a value that cannot be parsed is `invalid-option`). A line marks the present, and the chart reschedules only on the next edit or load, not as time passes.

The option `highlights: [{ timeSet, color, label? }]` shades time sets of the spec in the grid, with the `label` shown on hover.

### Editing in the chart

Bars can be dragged and resized and their progress edited, all snapped to calendar-aligned steps. A drag stops at the first step the Scheduler refuses: one where an edge would land somewhere else or, for a move or resize, where it would make something newly `late` or a `conflict`. A cause line then names the limit in the way, and dependents and new lateness are drawn while the drag is in progress. Releasing sends a single edit.

Moving a bar spends its slack and never touches an offset. The drop writes a `placement`, `'+2d'` after the earliest allowed start or `'-2d'` before the latest allowed end, rather than a new limit.

The limit mode edits the limits themselves. `L` toggles it, Escape leaves it, and holding Shift enters it for the moment.

- **Times.** Dragging a start or end handle writes an earliest start or a latest end there (`{ type: 'time', id, edge: 'start' | 'end', instant }`, milestones included). Dragging a whole bar or milestone writes both times and keeps the effort (`edge: 'both'`). The time that sets the edge is replaced, or one is added, and the placement on that side is cleared. A double-click on a time handle removes that time limit (`{ type: 'untime', id, edge }`).
- **Offsets.** Each offset is drawn as a labelled section of its dependency's arrow, from the anchor to the bound it sets. The handle at the arrowhead changes it (`{ type: 'offset', id, edge, list, ref: 'design.end', side: 'after', offset: '2d' }`; a negative offset flips the side), and a double-click on the section removes the dependency.
- **Wiring.** The rings at the edges, the terminals, connect entries. Dragging from a bar's edge onto another edge adds a dependency (`depend`); dragging an arrow's end onto another edge moves it (`rewire`), and dragging it off the bars removes it (`undepend`). The list and side follow from the two edges. A removal that would leave an entry with no limit to be placed by is refused.

With `effort_fit: 'flag'`, the default, the effort stays as it is and a span that differs from it shows as slack or lateness. With `'fit'`, setting the time of one edge also fits the effort to the new span.

### Feel and look

Dragged bars are drawn magnetically towards snap points (`drag_snap: 'magnetic'`, or `'step'` to show the snapped position instead). They resist with a rubber band when the drag is stopped (`drag_rubber`), settle with a spring on release, and glide when a drag moves other bars (`glide`, which has no effect with `'step'`). Under `prefers-reduced-motion: reduce`, snapping is `'step'` and nothing glides. Dragging near the left or right side scrolls the chart, which always reaches at least a viewport beyond all entries and now; scrollbars stay hidden unless `scrollbars: true`.

Arrows follow the dependencies. With `arrows: 'edges'`, the default, each dependency limit gets its own arrow from edge to edge, and `latest` limits enter their edge from the right; with `'entries'`, there is one arrow per dependent entry.

The chart follows the page's `color-scheme`, light or dark, and a `dark` or `light` class on the wrapper element settles it either way. Every color is a `--g-*` CSS custom property, open to override.

## Planned

- Time scales from centuries down to microseconds.
- Explicit handling of time zones and calendars.

## Try it

```bash
pnpm i
pnpm dev    # rebuilds dist/ on change
pnpm host   # serves the demo at http://localhost:5173
```

The demo lives in [index.html](index.html). A minimal chart looks like this:

```html
<link rel="stylesheet" href="dist/schedia.css" />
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

## Further reading

- Options and view modes, with their defaults: [src/render/view_modes.js](src/render/view_modes.js)
- How it is built: [doc/dev/architecture.md](doc/dev/architecture.md)
- Why it is built that way: [doc/dev/decisions.md](doc/dev/decisions.md)

## License

[MIT](license.txt). Schedia grew out of [Frappe Gantt](https://github.com/frappe/gantt) by Frappe Technologies.
