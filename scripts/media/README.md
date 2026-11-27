# README media

Scripts that produce the GIFs and screenshots in the toolkit README from a **real** Claude Code session. They are not part of either plugin and are never installed.

```bash
bash scripts/media/run.sh      # records both demos, then renders them into scripts/media/out/
```

What it does:

1. `make-demo-repo.sh` creates a small synthetic repository (a todo API with two tests) in a temporary folder.
2. `record.py` starts the real `claude` CLI in a pseudo-terminal with this repository's plugins (`--plugin-dir`), Haiku, user settings and MCP servers not loaded, edits auto-accepted and only `npm test` pre-allowed. It types the prompts, answers each permission prompt "Yes" once, accepts the workspace trust prompt for the demo folder, and saves everything the terminal received with timestamps (asciicast v2). Two modes: `handoff` (a coding turn, `/session-handoff:handoff`, a new session, `/session-handoff:resume`) and `guardian` (a coding turn, then `/guardian`, `tokens`, `composition` and `help`). Handoffs are written under the output folder, not to your handoff store.
3. `render.mjs` replays the recording into xterm.js in headless Chrome, shortens idle time, blanks account notices (login expiry, plan name) with spaces of the same width, and writes 2x PNG stills and a GIF.

The model's answers are whatever the session produced; nothing is edited. Review the output before copying it to `docs/assets/`.

Requirements: macOS or Linux, Python 3, `node` and `claude` on the `PATH`, Google Chrome (set `CHROME` to its path if it is not the macOS app), and `npm ci` here (run.sh does it). It makes real model requests on your account and saves the sessions' transcripts like any Claude Code session.
