# CLAUDE.md

tempogatchi: a Gantt chart library built on Temporal, forked from Frappe Gantt. Ignore upstream Frappe Gantt changes unless asked.

- Architecture: [doc/dev/architecture.md](doc/dev/architecture.md)
- Decisions: [doc/dev/decisions.md](doc/dev/decisions.md), about 900 lines under `###` headings. Don't read it whole: grep the headings or a term and read the matching sections. Record new decisions there with their reasons and rejected alternatives.
- Archive: [doc/dev/archive/](doc/dev/archive/) holds the specs and plans of finished work. The code, architecture.md and decisions.md are current; read the archive only when asked. Specs and plans in progress go to `doc/dev/specs/` and `doc/dev/plans/`, and move to the archive when done.
- The project is under active development: report inconsistencies, dead code or bugs you notice. Restructure when the current structure gets in the way of a change; backward compatibility is not required, but report significant changes.

## Commands

- `pnpm host`: dev server with the demo at <http://localhost:5173> (usually already running)
- `pnpm dev`: rebuild `dist/` on change. The demo (`index.html`) imports `src/` directly but loads CSS from `dist/`, so style changes need this or `pnpm build`.
- `pnpm build`: production build to `dist/`
- `pnpm test`: Vitest unit tests in `test/` without the slow fuzz tests (`pnpm vitest` to watch); `pnpm test:slow` runs those (`*.slow.test.js`); `pnpm test:all` runs both.
- `pnpm look [--drags] [--shots] [--shift] [--chart ID] [--out DIR]`: screenshots of each demo chart in headless Vivaldi, layout checks (overlapping handles, arrows through bars, detached offset bars, console errors) and, with `--drags`, drag probes (elements moving against the pointer; `--shift` holds the limit modifier). Needs `pnpm host`. A full `--drags` run takes minutes: pass `--chart ID` for the charts you changed.
- `pnpm lint`, `pnpm prettier`, `pnpm prettier-check`; CI runs these, the tests and the build

## Testing

See decisions.md, "Tests first in the core, eyes and probes for drawing".

- Core code (`src/core`, `src/spec`, `src/time`, the drag stepping in `src/input/drag.js`): write the test first, with every fix or feature.
- Render and input code: no new tests by default. Check the change with `pnpm look` (`--drags` when input changed), look at the screenshots, and let the user check the demo. The user asks for regression tests on accepted behaviour as one grouped step.
- Render and DOM tests pin behaviour the user has accepted, not a design. When one fails after an intended visual or interaction change, update or delete the test; never bend the code back to it. If unsure whether a change was intended, ask.
- While working, run the tests of the area you touched; `pnpm test:all` before a commit that ends a piece of work.
