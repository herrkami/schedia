# CLAUDE.md

tempogatchi: a Gantt chart library built on Temporal, forked from Frappe Gantt. Ignore upstream Frappe Gantt changes unless asked.

- Architecture: [doc/dev/architecture.md](doc/dev/architecture.md)
- Decisions: [doc/dev/decisions.md](doc/dev/decisions.md). Record new decisions there with their reasons and rejected alternatives.
- The project is under active development: report inconsistencies, dead code or bugs you notice. Restructure when the current structure gets in the way of a change; backward compatibility is not required, but report significant changes.

## Commands

- `pnpm host`: dev server with the demo at <http://localhost:5173> (usually already running)
- `pnpm dev`: rebuild `dist/` on change. The demo (`index.html`) imports `src/` directly but loads CSS from `dist/`, so style changes need this or `pnpm build`.
- `pnpm build`: production build to `dist/`
- `pnpm test`: Vitest unit tests in `test/` (`pnpm vitest` to watch). Add tests with every fix or feature.
- `pnpm look [--drags] [--shots] [--chart ID] [--out DIR]`: screenshots of each demo chart in headless Vivaldi, layout checks (overlapping handles, arrows through bars, detached gap bars, console errors) and, with `--drags`, drag probes (elements moving against the pointer). Needs `pnpm host`.
- `pnpm lint`, `pnpm prettier`, `pnpm prettier-check`; CI runs these, the tests and the build
