# Future

Ideas kept for later, not on the roadmap. Each needs its own design before work starts.

## Contexts with capacity

Dropped from the roadmap on 2026-12-08 (step 4 in decisions.md, "Roadmap: entries, time sets and contexts"). Origin: [archive/brainstorming_gantt.md](archive/brainstorming_gantt.md).

- **Context**: `{ id, name, availability: TimeSet = always, capacity = ∞ }`. A project, a person and a room are all contexts; an entry lists several (`contexts: [ids]`). Not "tracks" or "resources": a project is not a resource, a person is not a track.
- **Competing for time**: only finite capacity competes. With one person (capacity 1), each hour of available time goes to one entry. The time an entry may use = its window ∩ the availability of its contexts.
- **Either/or order**: "one thing at a time" is not a bound between two edges (A before B or B before A), so propagation cannot settle it. Windows stay exact; a swappable policy makes the order choices inside them, and scheduling fills the effort in that order without reordering. With competition, an entry's latest allowed start depends on the others.
- **Rendering**: rows grouped by context; a context's unavailable time shaded.
- Also deferred with it: capacity varying over time, nested contexts, a working-day effort unit (whose availability counts is the contexts' question), Mermaid-like sections in the renderer.

## Minimum piece

`minPiece` on a PlannedSlot: scheduling skips available stretches shorter than it; only the last remainder of the effort may be shorter.

```
available  ██ ███████ █ ████████
minPiece 1h, a 30min stretch skipped:
scheduled  ·· ███████ · ████
```
