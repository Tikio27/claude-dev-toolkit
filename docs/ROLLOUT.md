# Installation and rollback

Both components install independently, from this folder as a local marketplace. No network, no publishing, no remote repository.

**Rehearsed (M8, Claude Code 2.1.309, macOS):** the install and uninstall commands below were run with the real plugin CLI against an isolated configuration (no model or API requests, the CLI steps under a sandbox that denies all network access). The results are recorded under [Rehearsal results](#rehearsal-results). **Rehearsed again for vNext (`0.2.0-rc.1`, Claude Code 2.1.317 and 2.1.318, macOS, 2026-11-06):** the same cycle from a fresh clone of the candidate commit, with an isolated configuration, every CLI step and session without network access, and zero model requests; see [vNext rehearsal](#vnext-rehearsal-21317-and-21318). Not rehearsed: updating an installed plugin, project or local scope, a hosted (git or remote) marketplace, Linux, Windows, any other Claude Code version.

## Prerequisites

- Claude Code **2.1.309**, **2.1.317** or **2.1.318** with the Mods API (early access), macOS. Other versions and systems are unverified.
- Session Handoff: `node` 20 or later and `git` on the session's `PATH` (tested with Node 24.21 and Git 2.50.1).
- Install from a clean checkout of this repository: the installer copies the folder as it is on disk, including untracked and generated files.

## Stage 0: try per session (no installation)

Nothing is written to `~/.claude/settings.json` or the plugin registry:

```bash
claude --plugin-dir /path/to/claude-dev-toolkit/plugins/session-handoff \
       --plugin-dir /path/to/claude-dev-toolkit/plugins/context-guardian
```

Rollback: start Claude Code without the flags.

## Stage 1: install for your user

```bash
claude plugin marketplace add /path/to/claude-dev-toolkit          # registers the folder as a marketplace
claude plugin install session-handoff@claude-dev-toolkit --scope user
claude plugin install context-guardian@claude-dev-toolkit --scope user
```

Install either one alone if you prefer: Context Guardian works without Session Handoff, and its button can be hidden with `handoff_command` set to empty. Context Guardian prints "14 userConfig options not yet set" (its manifest declares 14 options); every option has a default, so nothing needs configuring.

**Cache behavior.** Installing copies each plugin into `<config dir>/plugins/cache/claude-dev-toolkit/<plugin>/<version>/` (the config dir is `~/.claude` unless `CLAUDE_CONFIG_DIR` is set). The copy is a snapshot: it contains every file in the folder you added, tracked or not, including each plugin's `test/` folder and any generated files (about 1.3 MB in total from a development checkout). Changes to the source folder do not reach the installed copy; reinstall to pick them up (updating was not rehearsed on 2.1.309). `claude plugin list` prints the source folder as "Read from", which can suggest otherwise; the registry (`~/.claude/plugins/installed_plugins.json`, field `installPath`) shows the cache path. That held on 2.1.309. **On 2.1.317 and 2.1.318 the source folder is read:** `claude plugin list --json` reports it as `readFromFolder`, and the debug log shows Context Guardian's `hooks.json`, Session Handoff's skills and the handoff script read from `<folder>/plugins/…`, not from the cache copy (which is still made, and is identical to the source). So on these versions edits or a branch switch in the source folder can reach new sessions: add the marketplace from a clean checkout of the version you install and leave it there unchanged. What happens when that folder is moved or deleted was not tested. **Updating** on these versions: move the source folder to the new version, then run `claude plugin marketplace update claude-dev-toolkit` and `claude plugin update <plugin>@claude-dev-toolkit` for each plugin; rehearsed for 0.2.0-rc.1 → rc.2 (2.1.317 and 2.1.318) and rc.2 → rc.3 (2.1.318), with options, permission rules, history records and handoffs kept.

Optional thresholds, set in `/config` or added to `~/.claude/settings.json`:

```json
{ "pluginConfigs": { "context-guardian": { "options": { "warn_percent": 60, "critical_percent": 80 } } } }
```

### Workspace trust

Hooks modules, and therefore Context Guardian, are loaded only after you accept the workspace trust prompt for the folder. In an untrusted folder Claude Code logs "hooks modules not loaded until workspace trust is accepted" and Context Guardian does nothing, without any message to the user. Session Handoff's skills are listed regardless.

### Optional: narrow permissions for Session Handoff

Without rules, Claude Code asks before a handoff skill runs its script in modes that ask; **in auto mode the command was observed to run with no dialog** (the skills themselves are user-only, `disable-model-invocation: true`, so only you can start them). To pre-approve only `create` and `resume` in modes that ask, add two exact rules that use **the path the skill actually runs**, not automatically the `installPath`. On 2.1.317 and 2.1.318 that is the source-folder path (`<folder>/plugins/session-handoff/scripts/handoff.mjs`); rules with the `installPath` never match there and you keep being asked. To find the path, start `/session-handoff:handoff` once in a mode that asks and copy the quoted path from the dialog (answer **1. Yes** once or **No**; never "don't ask again for: node \*", which adds a broad rule, and never "switch to auto mode", which lets later commands run with no dialog). The format and evidence are in the [Session Handoff README](../plugins/session-handoff/README.md#permissions). Verified on 2.1.317 and 2.1.318 (zero model requests): with source-folder rules `create` and `resume` become allowed, `list` and any other `node` script still ask. Re-check the path after a plugin or Claude Code update. Do not use broad rules such as `Bash(node:*)`.

## Stage 2 (optional): one repository only

Use `--scope project` to enable it through that repository's `.claude/settings.json`, which is shared with collaborators. Use `--scope local` for just you in that repository. This modifies that repository's `.claude/` folder, so it needs separate approval per repository. Not rehearsed.

## Rollback

Each step can be done on its own and undone independently.

| To undo | Command |
|---|---|
| Disable without uninstalling | `claude plugin disable context-guardian@claude-dev-toolkit` (or `session-handoff@…`) |
| Re-enable | `claude plugin enable context-guardian@claude-dev-toolkit` |
| Uninstall | `claude plugin uninstall context-guardian@claude-dev-toolkit` and `claude plugin uninstall session-handoff@claude-dev-toolkit` |
| Remove the marketplace | `claude plugin marketplace remove claude-dev-toolkit` |
| Remove options | uninstalling removes them on 2.1.317 and 2.1.318; otherwise delete `pluginConfigs.context-guardian@claude-dev-toolkit` from your settings |
| Remove permission rules you added | delete them from your settings by hand |
| Remove the leftover cache copy | delete `<config dir>/plugins/cache/claude-dev-toolkit` |
| Delete Context Guardian history | **before uninstalling:** `/guardian history`, then **Clear history** (it asks first); see below |
| Delete stored handoffs (Session Handoff only) | see below |

**What uninstalling leaves behind** (observed on 2.1.309): the cache copy of both plugins (56 files, about 1.3 MB), empty `enabledPlugins` and `extraKnownMarketplaces` entries in `settings.json`, an empty `plugins/installed_plugins.json`, any permission rules you added by hand, and all stored handoffs. None of it affects other plugins or settings, and none of it is loaded again. **Observed on 2.1.317 and 2.1.318:** the same, except that the cache copy is kept with an `.orphaned_at` marker (a later install of the same version replaced it), and Context Guardian's history store file is kept (below), and the plugins' options (`pluginConfigs`) are **removed**.

| After `claude plugin uninstall` (2.1.317 and 2.1.318) | |
|---|---|
| Plugin options (`pluginConfigs`: `history_enabled`, thresholds, language…) | **removed**. A reinstall starts with the defaults, so Context Guardian history is **off** again until you turn `history_enabled` back on |
| Context Guardian history (`<config dir>/plugins/store/context-guardian_*.json`) | **kept**, records included; still shown and exportable by `/guardian history` after a reinstall. Use **Clear history** before uninstalling to delete it |
| Handoff files (`~/.local/state/claude-dev-toolkit/handoffs/`) | **kept** |
| Permission rules you added by hand | **kept**; remove them yourself |

**Handoffs** are your data and uninstalling never deletes them. They are in `~/.local/state/claude-dev-toolkit/handoffs/` (or under `$XDG_STATE_HOME`). To delete one repository's, remove its `<repo>-<hash>` folder (`handoff.mjs list` prints the paths); to delete all: `rm -rf ~/.local/state/claude-dev-toolkit/handoffs`. The sibling `release-checks/` folder holds release-check reports; keep it unless you mean to remove them. **Context Guardian history** (vNext) is off by default (`history_enabled`), and then Context Guardian writes nothing outside the session. Turning it on creates **persistent local storage**: Context Guardian's own store file, `<config dir>/plugins/store/context-guardian_<marketplace>-<hash>.json` (mode `0600`; a `--plugin-dir` session uses a separate `context-guardian_inline-<hash>.json`). It holds per-conversation counts, times and salted hashes, never prompts, responses or paths. Observed on 2.1.317 and 2.1.318 (isolated configuration):

- a session with history off left the file byte-identical;
- **disabling** the plugin, **uninstalling** it and **removing the marketplace** each left the file and its records unchanged;
- **reinstalling** read it again: `/guardian history` showed the conversations saved before the uninstall, and they could be exported.

The supported way to delete it is **Clear history** in `/guardian history` (it asks first), so clear it **before** uninstalling if you want it gone. After an uninstall the records stay in that file until you reinstall and clear them, or delete the file yourself.

This is separate from **Claude Code's own session data** in the same configuration folder (conversation transcripts under `projects/`, the prompt history `history.jsonl`, backups, telemetry): Claude Code writes and keeps those whether or not these plugins are installed, and neither plugin reads, changes or deletes them.

## Rehearsal results

Isolated configuration, synthetic repository, no real user files touched (verified by hash), generation requests 0 and API requests 0 (`count_tokens` included):

| Step | Result |
|---|---|
| `marketplace add`, `install` for both plugins | Succeeded; both enabled (rehearsed at version 0.1.0; a `0.1.0-rc.1` prerelease installs and caches the same way); registry records the commit |
| Installed manifests | Identical to source; `plugin validate` on the cache copies gives the same result as on the source |
| Entrypoint from the cache copy (Node 24.21, Git 2.50.1) | `--help`, `create` and `resume` (CURRENT) worked; file `0600` in a `0700` directory; a secret-like line in the repository was not stored |
| Context Guardian in a real session | Loaded from the registry with its 8 events; `/guardian` opened the pane |
| Session Handoff skills | 2 skills listed |
| Permissions, no rules | `create`, `resume`, `list`, other `node`: ask; `git status`: allow |
| Permissions, two narrow rules | `create`, `resume`: allow; `list`, other `node`: ask |
| Untrusted folder | Trust dialog; hooks modules not loaded; skills still listed |
| `uninstall` ×2, `marketplace remove` | Succeeded; leftovers as listed above; the configuration was restored to its original plugin state |

## vNext rehearsal (2.1.317 and 2.1.318)

`0.2.0-rc.1` (commit `63e70ea`; `0.2.0-rc.2` changes only documentation and version fields), fresh clone, isolated configuration, every CLI step and session under a sandbox without network access, sessions with a scripted model: **0 model requests and 0 API requests in 20 sessions** (12 on 2.1.318, 8 on 2.1.317). Each version ran the full cycle with its own CLI.

| Step | Result on 2.1.317 and on 2.1.318 |
|---|---|
| `marketplace add`, `install` for both plugins | Succeeded; registry: version, `gitCommitSha` and an `installPath` in the cache; cache copy identical to the source; `plugin validate` on the cache copies passes (known warnings) |
| What is read | the source folder (`readFromFolder`), see Cache behavior |
| Context Guardian in a session | 8 events, `/guardian` registered, no hook errors; dashboard, Help, configuration guide (14 options, all default) and history view in English; dashboard, Help and the guide in Spanish (the Spanish history view on 2.1.318 only) |
| Session Handoff | 2 skills; the model's Skill-tool requests for both refused; a user-started handoff wrote only to the state folder (`0600` file, `0700` directory) |
| Permissions, no rules | `create`, `resume`, `list`, other `node`: ask; `git status`: allow |
| Permissions, two rules with the `installPath` | the check allows that path, but the skill runs the source-folder path: the real handoff still asked |
| Permissions, two rules with the source-folder path | `create`, `resume`: allow (handoff ran with no dialog); `list`, other `node`: ask |
| History | off by default, nothing written; on: the store file above, JSON and CSV export; kept through disable, uninstall and marketplace removal, read again after reinstall |
| `disable`, `uninstall` ×2, `marketplace remove` | Succeeded; afterwards `/guardian` and `/session-handoff:handoff` are unknown commands and no hook runs |
| Health check (2.1.318, installed) | both plugins VERIFIED installed and matching their source, 8 events, no API request |

## Checks before and after rollout

```bash
npm run test:all      # Node tests + engine tests
npm run release-check # the same plus validation and a source-integrity check; writes a report (docs/RELEASE.md)
npm run validate      # both plugins + marketplace
```

After a Claude Code update, re-run them: the Mods API is early access and may change.

After installing, open a new session in a trusted folder and confirm:
- the band shows `CTX —`, then `CTX n%` after the first reply;
- `/guardian` opens the pane;
- `/session-handoff:handoff` is listed.
