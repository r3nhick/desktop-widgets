# Desktop Widgets (GNOME Shell extension)

GJS ES modules, GNOME Shell 50–51. No build step: files are loaded as-is.

## Start of every task
1. Read `docs/ARCHITECTURE.md` (project map) instead of exploring the repo.
2. If `docs/HANDOFF.md` exists, read it: it is unfinished work from the previous session/agent.
3. Then open only the files/methods the task needs.
After finishing work in progress, run `/handoff`; after structural changes, run `/map`.

## Layout
- `extension.js` — shell side (huge, ~200 KB: grep, don't read whole).
- `prefs.js` — settings UI (huge, ~170 KB: grep, don't read whole).
- `widgets/<name>/` — one folder per widget. `lib/` — shared helpers. `utils/` — compat/lifecycle.
- `schemas/*.gschema.xml` — settings; after editing run `glib-compile-schemas schemas/`.
- `po/` translations (uk, ru).

## Checks
- Unit tests: `bun test` (tests in `tests/`, only for modules without `gi://` imports).
- Syntax check a file: `node --check <file>` is NOT valid for gi imports; use `gjs -m <file>` only for pure modules.
- Real testing needs log out/in (Wayland). Logs: `journalctl -f -o cat /usr/bin/gnome-shell`.

## Token economy
- Read files by range (`offset`/`limit`) and grep first; never read extension.js/prefs.js fully.
- Delegate test writing to the `tester` agent (`/test <module>`): it runs on a free model.
- Delegate searches to `explore` (Haiku). Keep replies short.
- Don't touch `*.bak`, `widget-preview-*.html`.
