// Secret redaction. Applied to every string the tool writes or prints.
// Keyword- and format-based only: no entropy heuristics, so git SHAs and
// hashes survive while known credential shapes do not.

const R = '[REDACTED]';

// Names that look secret-bearing. Short words (pass, pw, otp) must stand alone ("DB_PASS", "pass=") so "compass", "passed", "bypass" are untouched.
const KEYWORDS = String.raw`password|passwd|pwd|passphrase|pass[_-]?phrase|secret|token|api[_-]?key|apikey|access[_-]?key|account[_-]?key|private[_-]?key|signing[_-]?key|encryption[_-]?key|master[_-]?key|ssh[_-]?key|session[_-]?(?:id|key)|client[_-]?secret|credential|auth[_-]?key|shared[_-]?access[_-]?signature|(?<![A-Za-z])(?:pass|pw|otp)(?![A-Za-z])`
// A label that names a LOCATION or a NAME rather than a secret (ssh_key_path, signing_key_name, password_file, token_url) is left alone.
const NOT_A_VALUE = String.raw`(?![_-]?(?:path|file|dir|directory|name|url|uri|version)(?![A-Za-z]))`
// Label length is bounded (64 characters either side of the keyword) so the patterns stay linear on long runs of name characters such as "a-a-a-…" (repository text
// like a commit subject passes through here): an open-ended prefix made them quadratic. A name with more than 64 characters before the keyword is not recognised.
const LABEL = String.raw`[A-Za-z0-9_.-]{0,64}(?:${KEYWORDS})${NOT_A_VALUE}[A-Za-z0-9_.-]{0,64}`

// [name, regex, replacer]. Replacers keep the label and hide the value.
const PATTERNS = [
  ['private-key-block', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, () => `${R}:private-key`],
  ['url-credentials', /\b([a-z][a-z0-9+.-]{0,31}:\/\/)([^\s:@/]+):([^\s@/]+)@/gi, (_m, s) => `${s}${R}@`],
  ['url-token-user', /\b(https?:\/\/)([^\s:@/]{16,})@/gi, (_m, s) => `${s}${R}@`],
  ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{10,}/g, () => R],
  ['openai-key', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g, () => R],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, () => R],
  ['gitlab-token', /\bglpat-[A-Za-z0-9_-]{20,}/g, () => R],
  ['slack-token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, () => R],
  ['aws-access-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, () => R],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}\b/g, () => R],
  ['stripe-key', /\b[rs]k_(?:live|test)_[0-9A-Za-z]{16,}/g, () => R],
  ['npm-token', /\bnpm_[A-Za-z0-9]{36}\b/g, () => R],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, () => R],
  ['bearer', /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g, (_m, k) => `${k} ${R}`],
  // ---- labelled forms (M7). A label is a name that looks secret-bearing; the value after it is hidden, the label is kept. ----
  // Cookie headers: the whole header value.
  ['cookie-header', /\b((?:Set-)?Cookie)(\s*:\s*)([^\r\n]+)/gi, (_m, k, sep) => `${k}${sep}${R}`],
  // Signed-URL query parameters (cloud storage SAS and pre-signed URLs): ?sig=…, &X-Amz-Signature=…
  ['url-signature', /([?&;](?:sig|signature|X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|X-Goog-Signature|X-Goog-Credential)=)([^&\s"'#]{6,})/gi, (_m, k) => `${k}${R}`],
  // Connection strings keep nothing after the label: the rest of the line (or the quoted value) is hidden.
  ['connection-string', new RegExp(String.raw`\b([A-Za-z0-9_.-]{0,64}conn(?:ection)?[_-]?str(?:ing)?[A-Za-z0-9_.-]{0,64})(["']?\s*[:=]\s*)(?:"([^"\n]*)"|'([^'\n]*)'|([^\n]+))`, 'gi'),
    (_m, k, sep, dq, sq) => `${k}${sep}${dq !== undefined ? `"${R}"` : sq !== undefined ? `'${R}'` : R}`],
  // YAML block scalars: `passphrase: |` followed by lines indented DEEPER than the key (siblings and later keys are not part of the block).
  ['block-scalar', new RegExp(String.raw`^([ \t]*)(${LABEL})(["']?\s*[:=]\s*)([|>][+-]?)[ \t]*\n((?:\1[ \t]+[^\n]*(?:\n|$))+)`, 'gim'), (_m, ind, k, sep, mark) => `${ind}${k}${sep}${mark}\n${ind}  ${R}\n`],
  // Quoted values may contain spaces: "passphrase": "correct horse battery".
  ['assignment-quoted', new RegExp(String.raw`\b(${LABEL})(["']?\s*[:=]\s*)(["'])([^"'\n]{4,})\3`, 'gi'), (_m, k, sep, q, v) => (v === R ? _m : `${k}${sep}${q}${R}${q}`)],
  // NAME=value / name: "value" where the name looks secret-bearing (value: 6+ characters, no spaces).
  ['assignment', new RegExp(String.raw`\b(${LABEL})(["']?\s*[:=]\s*)(["']?)([^\s"'` + '`' + String.raw`,;)]{6,})\3`, 'gi'), (_m, k, sep, q) => `${k}${sep}${q}${R}${q}`],
];

export function redactText(input) {
  if (typeof input !== 'string' || input === '') return { text: input, count: 0, kinds: [] };
  let text = input;
  let count = 0;
  const kinds = new Set();
  for (const [name, re, fn] of PATTERNS) {
    text = text.replace(re, (...args) => {
      // Already-redacted text matches again on the next pass; it is left as it is and not counted twice.
      if ((name === 'assignment' || name === 'assignment-quoted') && args[4] === R) return args[0];
      const out = fn(...args);
      if (out !== args[0]) { count++; kinds.add(name); }
      return out;
    });
  }
  return { text, count, kinds: [...kinds] };
}

// Deep-redacts every string inside plain objects/arrays.
export function redactDeep(value, tally = { count: 0, kinds: new Set() }) {
  if (typeof value === 'string') {
    const r = redactText(value);
    tally.count += r.count;
    r.kinds.forEach((k) => tally.kinds.add(k));
    return r.text;
  }
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, tally));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, tally);
    return out;
  }
  return value;
}

// Paths whose contents must never be inspected or summarized.
const SENSITIVE_PATH = [
  /(^|\/)\.env(\..*)?$/i,
  /(^|\/)\.envrc$/i,
  /\.(pem|key|p12|pfx|jks|keystore|asc|gpg|kdbx)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /(^|\/)\.(npmrc|pypirc|netrc|pgpass|git-credentials|htpasswd)$/i,
  /(^|\/)(credentials|secrets?)(\.[a-z0-9]+)?$/i,
  /(^|\/)[^/]*secret[^/]*\.(json|ya?ml|toml|ini|txt)$/i,
  /(^|\/)\.aws\/|(^|\/)\.ssh\//i,
  /(^|\/)service[-_]?account[^/]*\.json$/i,
  /\.tfstate(\.backup)?$/i,
];

export function isSensitivePath(p, extra = []) {
  return SENSITIVE_PATH.some((re) => re.test(p)) || extra.some((re) => re.test(p));
}

export const REDACTED = R;
