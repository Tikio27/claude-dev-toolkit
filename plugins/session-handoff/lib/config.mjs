// Configuration: defaults < project file (.claude/session-handoff.json) < env.
// The project file is optional and only read, never written.
import { readFileSync, existsSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';

export const DEFAULTS = Object.freeze({
  storeDir: null,          // null → per-user state dir (outside the repo)
  keep: 20,                // handoffs retained per repository
  maxFiles: 60,            // changed files listed before summarizing the rest
  staleAfterHours: 72,     // age warning on resume
  sensitivePaths: [],      // extra regex sources for paths never inspected
});

export function defaultStoreRoot() {
  const base = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  return join(base, 'claude-dev-toolkit', 'handoffs');
}

export function loadConfig(projectRoot) {
  const cfg = { ...DEFAULTS, warnings: [] };
  const file = projectRoot ? join(projectRoot, '.claude', 'session-handoff.json') : null;
  if (file && existsSync(file)) {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      for (const k of Object.keys(DEFAULTS)) if (k in data) cfg[k] = data[k];
      cfg.source = file;
    } catch (e) {
      cfg.warnings.push(`ignored invalid config ${file}: ${e.message}`);
    }
  }
  const env = process.env;
  if (env.SESSION_HANDOFF_DIR) cfg.storeDir = env.SESSION_HANDOFF_DIR;
  if (env.SESSION_HANDOFF_KEEP) cfg.keep = Number(env.SESSION_HANDOFF_KEEP);

  if (cfg.storeDir && !isAbsolute(cfg.storeDir) && projectRoot) cfg.storeDir = resolve(projectRoot, cfg.storeDir);
  cfg.keep = Number.isInteger(cfg.keep) && cfg.keep > 0 ? cfg.keep : DEFAULTS.keep;
  cfg.sensitiveRegexes = [];
  for (const src of cfg.sensitivePaths || []) {
    try { cfg.sensitiveRegexes.push(new RegExp(src, 'i')); }
    catch { cfg.warnings.push(`ignored invalid sensitivePaths pattern: ${src}`); }
  }
  return cfg;
}
