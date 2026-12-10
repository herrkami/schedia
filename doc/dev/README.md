<div align="center">
    <h1>Schedia</h1>

**A light-weight Gantt library for Temporal.**

</div>

> [!WARNING]
> **Work in progress.** Schedia is under active development. It is not published on npm yet, and its API changes without notice.

## What it is

Schedia is a JavaScript library for beautiful, highly customizable Gantt charts, rendered as SVG. It started as a fork of the excellent [Frappe Gantt](https://github.com/frappe/gantt) and has since moved far away from it: all time handling is built on [Temporal](https://tc39.es/proposal-temporal/docs/) instead of `Date`, which makes working with time zones, calendars and arbitrary time scales precise and predictable.

## Works today

- **Temporal throughout.** Internally, every point in time is a `Temporal.Instant` and every duration a `Temporal.Duration`. Times in the spec accept `Temporal` objects and ISO strings (a date or a date-time), interpreted in the chart's `timeZone` (default UTC).
- **Readable spec.** A chart is `{ timeZone?, timeSets?, availability?, entries: [...] }`. An entry has `id` (letters, digits, `_` and `-` only), `name`, `kind`, `effort` (length), `start` and `end` (each `{ earliest?, latest? }` or `{ at }`, a lock) and optionally `progress`. A task or milestone needs at least one limit on some edge (`missing-limit` otherwise).
- **Limits and offsets.** A limit is a time or a dependency to an edge of another entry, with an offset: `{ after: 'A.end', offset: '2d' }`, `{ before: 'M.start', offset: '1d' }`, or as strings `'A.end'`, `'2d after A.end'`, `'1d before M.start'`; a bare `'A'` is `'A.end'` after and `'A.start'` before. An offset is not negative and is calendar time unless it names a TimeSet (`offset: { duration: '1d', in: 'office' }`). `earliest` and `latest` take lists; the latest `earliest` and the earliest `latest` win.
- **Kinds.** `task` (default) needs an `effort`. A `milestone` has no effort and sits at its earliest start, else at its latest end. A `group` has no effort, needs limits on both edges, and spans exactly from one to the other (usually locks on its children, `start: { at: 'A.start' }, end: { at: 'C.end' }`); ending before it starts is `empty-group`.
- **As early or as late as possible.** An entry with an earliest limit is scheduled as early as possible; one with only a latest end is scheduled as late as possible, ending there.
- **Windows and slack.** From all limits, every edge gets a window: the earliest and latest instant it can take. Slack before and after is an estimate of how far a drag can move an entry earlier or later before it reaches its earliest allowed start or makes an edge late; it is drawn as a dotted line on each side of the bar, labelled `1d`. An entry with no slack after is critical (outlined). The part of a bar after a latest limit is late: shaded, labelled (`1d late`), with a line at the limit that names what sets it (`by 2d after end of Draft`, `for C`). Hover text on each mark says what it means and what to do. A missed own latest limit is a `late` problem; limits that cannot all hold are a `conflict` problem: earliest limits win and the entry holding the latest limit is late. With the option `conflicts: 'flag'` an entry's own times win instead, and a dependency that contradicts them gives way (`dropped-dependency`).
- **Offsets and placement.** An offset is drawn as a labelled section of its dependency's arrow, from the anchor to the bound it sets, with a handle at the arrowhead to Shift-drag it; an offset edit is an `offset` request (`{ type: 'offset', id, edge, list, ref: 'design.end', side: 'after', offset: '2d' }`; a negative offset flips the side). `depend`, `undepend` and `rewire` requests add, remove and retarget a dependency (`{ type: 'depend', id, edge, ref: 'design.end' }`); the list and side follow from the two edges. Moving a bar uses its slack and never changes an offset: a drop writes a `placement` (`'+2d'` after the earliest allowed start, `'-2d'` before the latest allowed end), not a limit.
- **Now and progress.** Progress is set by hand. Nothing moves to now: remaining effort that lies before now is overdue effort, shaded in the bar (`2d overdue`) and reported as the problem `overdue-effort`. Now is the clock unless the option `now` sets it (an Instant or a time string; `null` is the clock; an unparseable value is the problem `invalid-option`). A line marks now; the chart does not reschedule as time passes until the next edit or load. An entry's parts (`planned: [...]`) are scheduled one after another.
- **Highlights.** The option `highlights: [{ timeSet, color, label? }]` shades time sets of the spec in the grid; the `label` shows on hover.
- **Interactive dragging.** Drag and resize bars and edit progress, snapped to calendar-aligned steps. A drag stops at the first step the Scheduler refuses (an edge landing elsewhere; for a move or resize also a new `late` or `conflict`), a cause line names the limit, and dependents and new lateness are drawn while you drag; release sends one edit. Arrows are drawn from dependencies. In the limit mode (`L` toggles it, Escape leaves it, or hold Shift) drag a start or end handle to write an earliest start or a latest end there (`{ type: 'time', id, edge: 'start' | 'end', instant }`, a milestone's too), or a whole bar or milestone to write its times keeping the effort (`edge: 'both'`); the time that sets the edge is replaced, else one is added, and the placement on that side is cleared. In the limit mode a double-click on a time handle removes that time limit (`{ type: 'untime', id, edge }`), on an offset section the dependency; drag the handle on an arrowhead to change its offset, and the rings (terminals) to wire: from a bar's edge onto another edge adds a dependency (`depend`), an arrow's end onto another edge moves it (`rewire`), off the bars removes it (`undepend`). A removal that would leave an entry without a limit to be placed by is refused. With `effort_fit: 'flag'` (default) the effort stays and a span that differs shows as slack or late; with `'fit'` a one-edge time also fits the effort to the new span.
- **Drag feel.** Dragged bars are pulled magnetically toward snap points (`drag_snap: 'magnetic'`, or `'step'` to show the snapped position), resist with a rubber band when the drag is stopped (`drag_rubber`), settle with a spring on release and glide when a drag moves other bars (`glide`, no effect with `drag_snap: 'step'`). `prefers-reduced-motion: reduce` means `drag_snap: 'step'` and no glide. Dragging near the left or right side of the chart scrolls the chart, and scrollbars are hidden unless `scrollbars: true`.
- **Arrows.** `arrows: 'edges'` (default) draws one arrow per dependency limit, edge to edge (`latest` limits enter their edge from the right); `'entries'` draws one per dependent entry.
- **Scroll range.** The chart scrolls at least a viewport beyond all entries and now.
- **Light and dark themes.** The chart follows the page's `color-scheme`; a `dark` or `light` class on the wrapper element forces one. Colors are `--g-*` CSS custom properties you can override.

## Planned

- Time scales from centuries down to microseconds.
- Explicit time zone and calendar handling.

## Try it

```bash
pnpm i
pnpm dev    # rebuilds dist/ on change
pnpm host   # serves the demo at http://localhost:5173
```

The demo is [index.html](index.html). A minimal chart:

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

## Configuration and internals

- Options and view modes, with their defaults: [src/render/view_modes.js](src/render/view_modes.js)
- Architecture: [doc/dev/architecture.md](doc/dev/architecture.md)
- Design decisions: [doc/dev/decisions.md](doc/dev/decisions.md)

## The name

Schedia (Greek σχεδία, *schedía*) is a raft: a flat craft of logs or planks tied together, like the one Odysseus builds to leave Calypso's island. The word belongs to σχέδιος, "offhand, improvised", and the ancient lexicon calls the raft one "made off-hand". In modern Greek the same family plans: σχέδιο is a plan or design, and its plural σχέδια (*schédia*) differs from the raft only in the stressed syllable.

Schedia does both: it schedules a plan, and within the slack of that plan its entries can still be moved freely.

## License

[MIT](license.txt). Based on [Frappe Gantt](https://github.com/frappe/gantt) by Frappe Technologies.
