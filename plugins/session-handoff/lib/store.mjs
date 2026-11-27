// Local-first handoff storage: one directory per repository, private files,
// bounded retention. Nothing leaves the machine.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, unlinkSync, chmodSync, existsSync, statSync, openSync, writeSync, fsyncSync, closeSync, linkSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { defaultStoreRoot } from './config.mjs';

export function repoKey(root, name) {
  const slug = (name || 'repo').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 40);
  return `${slug}-${createHash('sha256').update(root).digest('hex').slice(0, 10)}`;
}

/** Where handoffs of a repository whose NAME redaction alters were filed before M6 (under the raw name): one deterministic path, or null. */
export function legacyStoreDirFor(cfg, root, rawName, redactedName) {
  if (cfg.storeDir || rawName === redactedName) return null;
  return join(defaultStoreRoot(), repoKey(root, rawName));
}

export function storeDirFor(cfg, root, name) {
  // A configured storeDir is used as-is (it is already per project); the
  // default per-user store is partitioned by repository.
  return cfg.storeDir || join(defaultStoreRoot(), repoKey(root, name));
}

const stamp = (iso) => iso.replace(/[:]/g, '-').replace(/\.\d+Z$/, 'Z');
const slug = (s) => (s || 'detached').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 50);

// File names: <UTC second>_<branch>.md; a further handoff in the same second gets <UTC second>_<branch>~<n>.md (n = 2, 3, …). "~" cannot occur in a
// slug, so the sequence is never confused with a branch name ending in "-2". Old names (…-2.md from earlier versions) still parse, with sequence 1.
const NAME = /^(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ)_(.*?)(?:~(\d+))?\.md$/;
const LISTED = /^\d{4}-\d\d-\d\dT.*\.md$/;
const orderKey = (f) => { const m = NAME.exec(f); return m ? { stamp: m[1], seq: m[3] ? Number(m[3]) : 1, name: f } : { stamp: f, seq: 1, name: f }; };
/** Creation order: second, then sequence within the second, then name (only two processes racing in one second on DIFFERENT branches tie, and then the name decides). */
export const byCreation = (a, b) => { const x = orderKey(a), y = orderKey(b); return x.stamp < y.stamp ? -1 : x.stamp > y.stamp ? 1 : x.seq - y.seq || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0); };

const STALE_TEMP_MS = 60 * 60 * 1000;
function dropStaleTemps(dir) {
  for (const f of readdirSync(dir)) {
    if (!f.startsWith('.tmp-')) continue;
    try { if (Date.now() - statSync(join(dir, f)).mtimeMs > STALE_TEMP_MS) unlinkSync(join(dir, f)); } catch { /* someone else removed it */ }
  }
}
function fsyncDir(dir) { try { const fd = openSync(dir, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } } catch { /* not supported here */ } }

/**
 * Writes the handoff atomically and never overwrites: the content goes to a private temporary file in the same directory (0600, fsynced), then is
 * linked to its final name (link fails with EEXIST instead of replacing), so a crash leaves either no handoff or a complete one, never a truncated
 * newest file. Racing creators retry with the next sequence number. Falls back to rename where hard links are not available.
 */
export function saveHandoff(dir, createdAt, branch, markdown) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  dropStaleTemps(dir);
  const tmp = join(dir, `.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
  const fd = openSync(tmp, 'wx', 0o600);
  try { writeSync(fd, markdown); fsyncSync(fd); } catch (e) { closeSync(fd); try { unlinkSync(tmp); } catch { /* gone */ } throw e; }
  closeSync(fd);
  chmodSync(tmp, 0o600);
  const base = `${stamp(createdAt)}_${slug(branch)}`;
  const taken = readdirSync(dir).filter((f) => f.startsWith(stamp(createdAt) + '_')).map((f) => orderKey(f).seq);
  try {
    for (let n = (taken.length ? Math.max(...taken) : 0) + 1, tries = 0; tries < 500; n++, tries++) {
      const file = join(dir, n === 1 ? `${base}.md` : `${base}~${n}.md`);
      try { linkSync(tmp, file); }
      catch (e) {
        if (e.code === 'EEXIST') continue;
        if (['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV', 'EOPNOTSUPP'].includes(e.code)) { if (existsSync(file)) continue; renameSync(tmp, file); fsyncDir(dir); return file; }
        throw e;
      }
      unlinkSync(tmp); fsyncDir(dir); return file;
    }
    throw new Error('could not find a free handoff name');
  } catch (e) { try { unlinkSync(tmp); } catch { /* already moved */ } throw e; }
}

export function listHandoffs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => LISTED.test(f)).sort(byCreation).map((f) => join(dir, f));
}

export function latestHandoff(dir) {
  const all = listHandoffs(dir);
  return all.length ? all[all.length - 1] : null;
}

export function prune(dir, keep) {
  const all = listHandoffs(dir);
  const remove = all.slice(0, Math.max(0, all.length - keep));
  remove.forEach((f) => unlinkSync(f));
  return remove;
}

export const readHandoff = (file) => readFileSync(file, 'utf8');
