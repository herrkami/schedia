## Task: two lists, separated by who edits them

| List | Edited by | Contents |
| --- | --- | --- |
| `planned[]` | user only | `effort`, `from`, `until`, constraints, preferences |
| `scheduled[]` | scheduler only | intervals with `start` / `stop`, each pointing to a planned item |

```json
{
  "id": "B",
  "kind": "task",
  "title": "Review",
  "context": "company_a",
  "status": "open",
  "planned": [
    {
      "id": "B1",
      "effort": "PT8H",
      "from": [{ "ref": "A.stop" }, "2026-12-08"],
      "until": { "ref": "M.start", "offset": "-P1D" },
      "prefer": { "until": { "ref": "C.start" } }
    }
  ],
  "scheduled": [
    { "item": "B1", "start": "…", "stop": "…" }
  ]
}
```

*   **`status`**: `open` / `done` / `dropped`. The scheduler ignores `done` and `dropped`.
*   **Categories don't mix**: `effort` describes the work itself; `from` / `until` describe the period the work is allowed to happen in.
*   `due` is not a separate field; it is `until`.
*   **`planned` is a list**: the user can split a task by hand (e.g. Mon 4 h, Tue 4 h). Total effort = sum of the items, never stored separately. Planned items have IDs.
*   **`scheduled` is a list**: a planned item can turn into several intervals (e.g. across a weekend). Each interval points to its planned item via `item`. This replaces frappe-gantt's `exclude days`.
*   **`scheduled` is stored**, not recomputed on demand, because the scheduler uses inputs that aren't in the file.
*   Placing a task by hand = editing `planned` (e.g. narrowing `from` / `until`). The scheduler then updates `scheduled`.

## Kinds

Every task has an explicit **`kind`**. New kinds can be added later; the arbiter checks rules per kind.

| Kind | Uses free time | Effort |
| --- | --- | --- |
| `task` | yes (its effort) | any |
| `group` | no | **must be 0 for now** (arbiter enforces it) |
| `milestone` | no | none |

*   **`from` / `until` mean the same for every kind** (see "Time values and references"). There is no group-specific rule.
*   **A group spans its children via references**, e.g. `from: A.start`, `until: C.stop`. Since a group doesn't use free time, it starts and ends exactly at its hooks.
*   Work that belongs to the group itself (coordination, review, …) becomes an ordinary child task.
*   **Milestone** = `kind: "milestone"` (not recognised by `effort: PT0S`).

## Time values and references

*   Every time value is either a **fixed time** (date/time) or a **hook** (reference): `{ "ref": "A.stop", "offset": "P2D" }`.
*   References point to **scheduled** times: `A.stop` = end of A's last scheduled interval, `A.start` = start of its first. `A1.stop` targets a single planned item.
*   **`from` / `until` can be lists** that mix hooks and fixed times, e.g. `until: [{ "ref": "C.stop" }, "2026-12-18T19:00…"]`.
*   **Same meaning for every kind, distinguished by value type:**
    *   **Hook**: determines the position. The item ends when the hook occurs; the hook's chain decides when that is.
    *   **Fixed time**: a deadline (or earliest start). It actively drives the schedule: the scheduler works backwards from it to find when work must start, also arranging the chain behind the hooks. If it can't be met, it raises a **time violation warning for that specific time** (negative slack, see "Scheduler"). The item still ends when the hook says.
*   **`offset`**: defaults to **`"auto"`**. The scheduler then picks the gap with heuristics per case, e.g. a hook to a milestone acts as a due date ("done by"), a hook to a following task means "done before it starts". An **explicit offset** (e.g. `"PT0S"`, `"-P1D"`) fixes the gap and overrides the scheduler.
*   An explicit offset can create conflicts, e.g. `from: { "ref": "A.start", "offset": "PT0S" }` between two tasks asks for both at once in the same free time. See "Postponed".
*   The short form `"A.stop + 2d"` is only for text input; the file always uses the structured form.

## Constraints and preferences (both live in `planned`)

|  | Rule about one task | Rule relating tasks |
| --- | --- | --- |
| **Constraint** (must hold) | `until: 2026-12-11`, `minPiece: PT1H` | `from: A.stop`; `from: A.start` + `until: B.stop` |
| **Preference** (should hold) | `prefer.hours`: mornings | `prefer.from: A.stop` |

*   **Preferences use the same keys as constraints, placed under `prefer`.** `until` must hold, `prefer.until` should hold. One vocabulary; making a rule softer means moving it into `prefer`.
*   Dependencies = `from` / `until` that point to another task (no separate dependency model needed).
*   Order of precedence: **constraints > explicit user preferences > policy heuristics**.
*   The scheduler may freely rearrange anything the user hasn't specified, but must not break orderings the user set explicitly.
*   Dragging in the UI (e.g. C before B) writes into `prefer` and **replaces** that item's previous order preferences instead of adding more.
*   Missed fixed times = warning (see above). Conflicting preferences = the arbiter drops one and reports which one and why.
*   No `rank` field; order comes from preferences.

## Availability

*   Excluded times (weekends, holidays, …) are **availability**, not task data.
*   Separate calendar, read by the scheduler: weekly hours per weekday plus exceptions (see example).
*   Each hour of availability can be used by one task only. "Free time" = availability not yet given to a task.

## Scheduler

### Principle: calculate what's determined exactly, use heuristics only for the rest

*   **The scheduler is a constraint solver.** Sometimes there are several valid solutions, sometimes none.
*   **Step 1 – constraint propagation (exact).** Hooks, offsets and fixed times form a _Simple Temporal Network_: every rule is a bound on the gap between two points in time.

| Rule | As a bound |
| --- | --- |
| `B.from: A.stop` | B.start − A.stop ≥ 0 |
| fixed time in `until` | C.stop ≤ Fri 19:00 |
| explicit offset `PT0S` | C.start − A.start = 0 (≥ 0 and ≤ 0) |

*   A standard algorithm (shortest paths over these bounds) computes for every point at once:
    *   **earliest possible time** (forward pass) = when you **can** start
    *   **latest possible time** (backward pass from deadlines) = when you **must** start
    *   **slack** = latest − earliest. **Should** = what the policy picks within this range.
    *   **fully constrained** = earliest equals latest; nothing left to decide.
    *   **conflict** = contradicting bounds ("negative cycle"). Found before any heuristic runs; the cycle names exactly the rules involved.
    *   A deadline that can't be met shows up as **negative slack** ("x is 2 days late, start was due Tuesday"), not as a failure. Tasks with zero or negative slack form the **critical path**.
*   **Step 2 – heuristics, only for what's left.** "Only one thing at a time" can't be written as such a bound; it's an either/or (A before B **or** B before A). Propagation can't settle those choices, so the policy makes them within the computed ranges.
*   Hard part (scheduler, not data format): with one person, the backward pass must also go through availability, and tasks compete for the same free time, so one task's latest start depends on the others.

### Pipeline

```
planned ──► Arbiter ──► Policy ──► Placement ──► scheduled
              │
              └──► report to user (conflicts, negative slack, dropped preferences)
```

*   **Arbiter** = propagation (exact): computes ranges, fixed points and conflicts; resolves conflicting preferences; checks rules per kind; reports problems.
*   **Policy** (swappable, heuristics): makes the either/or order choices within the ranges and selects planned items. Initially a simple heuristic based on the user's preferences plus a fixed tie-breaker.
*   **Placement** (fixed): goes through the ordered items one by one and fills their effort into free time. Never reorders anything, never splits except at gaps in availability.
*   Interface between policy and placement: an ordered list of planned items.
*   The policy does **not** split planned items (for now).
*   Placement may need to report back to the policy when an item can't be placed (`from` / `until` or dependencies too tight).

## Architecture (proposal, not yet discussed)

*   **Scheduler** as its own small library (propagation, policy, placement): reads `planned`, writes `scheduled`, no UI.
*   **Gantt view** ([temporal\_gantt](https://github.com/herrkami/temporal_gantt)) only displays `scheduled` and writes to `planned` when dragging. Date calculations, `exclude days` and dependency logic move out of it.

