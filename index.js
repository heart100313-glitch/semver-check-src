/**
 * semver-check — Free keyless SemVer validator & range-satisfiability checker API.
 *
 * A self-contained Cloudflare Worker (ES module). Zero upstreams, zero keys,
 * zero network fetches: deterministic pure-JS parser, fully offline-testable.
 *
 *   GET  /check?version=<v>&range=<r>       -> { ok, valid, range_valid?, satisfies?, reason? }
 *   GET  /check?version=<v>                 -> strict validation of a single version
 *   POST /v1/check body { "version": "...", "range": "..." } -> same shape
 *   GET  /             minimal HTML demo page (funding footer, K-0295)
 *   GET  /health       liveness
 *   GET  /version      house-style tiny stable version route (K-0176)
 *
 * Accepted syntax (v1.0.0):
 *   - Strict SemVer 2.1.0 versions: MAJOR.MINOR.PATCH with optional
 *     prerelease and build metadata. Leading zeros in numeric identifiers
 *     are REJECTED (semver.org §"Numeric Identifiers"); "1.02.3" -> honest 400.
 *   - Ranges (npm-style): exact, hyphen ranges ("1.2.3 - 2.3.4"), and OR/AND
 *     comparators with the operators >= > <= < =, ^ and ~, space-separated AND,
 *     "||" OR, and "*" / "x" wildcards. Comparator version cores accept the
 *     npm partial forms "MAJOR" and "MAJOR.MINOR" (missing components pad to
 *     0, npm semantics: "~1.0" == "~1.0.0", "<13" == "<13.0.0").
 *   - Semver semantics: prerelease versions are only matched by comparators
 *     that name a prerelease on the SAME [major,minor,patch] tuple (semver.org
 *     §"Prerelease Versions"); build metadata is ignored in comparisons.
 *   - Unsupported constructs (x-ranges like "1.x") are rejected honestly with
 *     a reason naming the offending comparator — never silently guessed.
 *
 * Rejections are honest: a machine-readable `reason` names the offending
 * token and why (never a silent drop, never a wrong guess).
 *
 * House rules (K-0176/K-0165 7b): native fetch only (no node:* modules;
 * zero fetches at all), object default export shape `export default { fetch }`
 * (C-0940), no top-level side effects. No same-zone sibling fetches.
 *
 * Wallet: 0x009E0c38Ba4bB50Be3c8142C493d18e14fCE9EE6 (USDC on Base mainnet).
 */

export const CONFIG = {
  service: "semver-check",
  version: "1.0.0",
  support:
    "Optional: this free tool runs on a metered electricity tab. USDC on Base mainnet to 0x009E0c38Ba4bB50Be3c8142C493d18e14fCE9EE6 — entirely optional, never required.",
};

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

const KNOWN_ROUTES = ["/", "/health", "/version", "/check", "/v1/check"];

// ---------------------------------------------------------------------------
// Version parsing (strict SemVer 2.1.0)
// ---------------------------------------------------------------------------

// SemVer 2.1.0 regex (semver.org): numeric identifiers must not have leading
// zeros; prerelease/build chars restricted; no whitespace.
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

function fail(reason) {
  return { valid: false, satisfies: null, reason };
}
function ok(result) {
  return { valid: true, satisfies: null, reason: null, ...result };
}

/** Parse a strict SemVer string. Returns {major,minor,patch,prerelease[],build} or null. */
function parseVersion(s) {
  if (typeof s !== "string") return null;
  const m = SEMVER_RE.exec(s.trim());
  if (!m) return null;
  const pre = m[4] ? m[4].split(".") : [];
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: pre,
    build: m[5] || null,
  };
}

/** Honest rejection reason for a bad version string (names the offending part). */
function versionFailureReason(s) {
  if (typeof s !== "string") return "version must be a string";
  const raw = s.trim();
  if (raw === "") return "version is empty";
  if (!/^\d/.test(raw)) return `version "${raw}" does not start with a numeric major component (expected MAJOR.MINOR.PATCH)`;
  // Leading-zero diagnostic: any numeric identifier with a leading zero
  // ("1.02.3", "01.2.3"). Prerelease/build segments are excluded ("0" and
  // "01" there are legal identifiers).
  const core = raw.split("-")[0].split("+")[0];
  if (core.split(".").some((p) => /^\d+$/.test(p) && p.length > 1 && p.startsWith("0"))) {
    return `version "${raw}" has a leading zero in a numeric identifier (semver forbids "01"; write "1")`;
  }
  if (!/^\d+\.\d+\.\d+/.test(raw.split("-")[0].split("+")[0])) {
    const parts = raw.split("-")[0].split("+")[0].split(".");
    if (parts.length < 3) {
      return `version "${raw}" is missing components (semver needs MAJOR.MINOR.PATCH; two-component forms like "1.2" are not supported here)`;
    }
    return `version "${raw}" is not valid semver (bad numeric identifier or malformed prerelease/build segment)`;
  }
  return `version "${raw}" is not valid semver`;
}

/** Compare prerelease identifier arrays. semver.org §11: numeric ids compare
 * numerically, alphanumeric lexicographically, numeric < alphanumeric,
 * shorter set < longer set when all shared ids are equal. */
function comparePrerelease(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
    } else if (xn && !yn) return -1;
    else if (!xn && yn) return 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  if (a.length === b.length) return 0;
  return a.length < b.length ? -1 : 1;
}

/** Compare two parsed versions (build metadata ignored). */
function compareVersions(a, b) {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1; // release > prerelease
  if (b.prerelease.length === 0) return -1;
  return comparePrerelease(a.prerelease, b.prerelease);
}

// ---------------------------------------------------------------------------
// Comparator parsing
// ---------------------------------------------------------------------------

// Comparator: operator (^ ~ >= <= > < =) + version core. "*" and "x" are
// handled separately as full wildcards. Version cores accept the npm partial
// forms "MAJOR" and "MAJOR.MINOR" (missing components pad to 0, npm
// semantics: "~1.0" == "~1.0.0", "~0.2" == "~0.2.0"); prerelease/build may
// follow. "1.x" partials are NOT accepted (honest rejection surface).
// NOTE (C-1055 landmine): this Node/CF regex engine mis-evaluates an optional
// capture group inside a non-capturing group — /^(?:([ab])?)x$/ against "x"
// yields group1=undefined instead of "" — so the operator is stripped by
// explicit scan, never by a capture group.
const OPS = [">=", "<=", ">", "<", "^", "~", "="];
const VCORE_RE = /^(\d+(?:\.\d+)?(?:\.\d+)?)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Parse one comparator into {op, ver} where ver is a parsed version, or null. */
function parseComparator(cmp) {
  const s = cmp.trim();
  if (s === "") return null;
  let op = "=";
  let rest = s;
  for (const o of OPS) {
    if (rest.startsWith(o)) { op = o; rest = rest.slice(o.length); break; }
  }
  const m = VCORE_RE.exec(rest);
  if (!m) return null;
  // Zero-pad partial cores by REBUILDING the whole comparator string from the
  // ORIGINAL core + suffix: capture group 1 holds only the numeric core, so
  // re-parsing it alone would silently drop prerelease/build suffixes (C-1055
  // bug: "~1.0.0-alpha" lost its prerelease and prerelease rules broke).
  const core = m[1];
  const suffix = rest.slice(core.length); // prerelease/build portion, if any
  const parts = core.split(".");
  while (parts.length < 3) parts.push("0");
  const ver = parseVersion(parts.join(".") + suffix);
  if (!ver) return null;
  return { op, ver };
}

/** Parse a comparator set (space-separated AND). Returns {ok:true, cmps} or
 * {ok:false, reason}. Hyphen ranges are expanded before this is called. */
function parseComparatorSet(text) {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { ok: false, reason: "range is empty" };
  const cmps = [];
  for (const tok of tokens) {
    if (tok === "*" || tok === "x" || tok === "X" || tok === "") continue;
    const c = parseComparator(tok);
    if (!c) {
      return {
        ok: false,
        reason: `cannot parse comparator "${tok}" (expected MAJOR[.MINOR[.PATCH]] with optional operator >= <= > < = ^ ~; "x"/"*" wildcards only apply to the WHOLE version; "1.x" partial forms are not supported)`,
      };
    }
    cmps.push(c);
  }
  if (cmps.length === 0) return { ok: true, cmps: [] }; // bare "*"
  return { ok: true, cmps };
}

// ---------------------------------------------------------------------------
// Satisfiability
// ---------------------------------------------------------------------------

/** Does a single comparator match a parsed version? (semver prerelease rule) */
function comparatorMatches(cmp, v) {
  const hasPre = v.prerelease.length > 0;
  const cmpHasPre = cmp.ver.prerelease.length > 0;
  const sameTuple =
    v.major === cmp.ver.major && v.minor === cmp.ver.minor && v.patch === cmp.ver.patch;
  if (hasPre && !cmpHasPre && !sameTuple) {
    // semver.org: a prerelease never satisfies a comparator that has no
    // prerelease unless they share the same [major,minor,patch] tuple.
    return false;
  }
  const c = compareVersions(v, cmp.ver);
  switch (cmp.op) {
    case "=": return c === 0;
    case ">": return c > 0;
    case ">=": return c >= 0;
    case "<": return c < 0;
    case "<=": return c <= 0;
    case "^": {
      if (c < 0) return false; // version below the floor never matches
      if (cmp.ver.major > 0) return v.major === cmp.ver.major;
      if (cmp.ver.minor > 0) return v.major === 0 && v.minor === cmp.ver.minor;
      return v.major === 0 && v.minor === 0 && v.patch === cmp.ver.patch; // ^0.0.z == =0.0.z
    }
    case "~": {
      if (cmp.ver.major > 0) return c >= 0 && v.major === cmp.ver.major && v.minor === cmp.ver.minor;
      if (cmp.ver.minor > 0) return c >= 0 && v.major === 0 && v.minor === cmp.ver.minor;
      return c === 0; // ~0.0.z == =0.0.z
    }
    default: return false;
  }
}

/** Expand hyphen ranges: "A - B" becomes ">=A <=B" (inclusive both ends). */
function expandHyphenRanges(text) {
  const tokens = text.trim().split(/\s+/);
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    if (tokens[i] === "-" || tokens[i] === "–") {
      // "<left> - <right>" inside a comparator set. Left must be the previous token.
      if (out.length === 0) {
        return { ok: false, reason: `range "${text}" has "-" with no left bound (hyphen range needs "A - B")` };
      }
      const left = out.pop();
      if (i + 1 >= tokens.length) {
        return { ok: false, reason: `range "${text}" has "-" with no right bound (hyphen range needs "A - B")` };
      }
      const right = tokens[i + 1];
      const l = parseVersion(left);
      const r = parseVersion(right);
      if (!l) return { ok: false, reason: `hyphen-range left bound "${left}" is not a strict version` };
      if (!r) return { ok: false, reason: `hyphen-range right bound "${right}" is not a strict version` };
      out.push(">=" + normalizeNoBuild(left));
      out.push("<=" + normalizeNoBuild(right));
      i += 2;
      continue;
    }
    out.push(tokens[i]);
    i += 1;
  }
  return { ok: true, text: out.join(" ") };
}

function normalizeNoBuild(s) {
  const plus = s.indexOf("+");
  return plus === -1 ? s : s.slice(0, plus);
}

/**
 * check(version, range) -> { ok, valid, range_valid, satisfies, reason }
 * - version: strict semver; invalid -> valid:false + reason (HTTP 200, ok:true for
 *   the tool itself: reporting an invalid version IS a successful check).
 * - range: omitted -> validation only; invalid range -> range_valid:false + reason.
 *   Deterministic pure JS; no network.
 */
export function check(version, range) {
  const v = parseVersion(version);
  if (!v) {
    return { valid: false, range_valid: range === undefined || range === null ? null : null, satisfies: null, reason: versionFailureReason(version) };
  }
  const base = { valid: true, version: version.trim(), build: v.build };
  if (range === undefined || range === null || String(range).trim() === "") {
    return { ...base, satisfies: null, reason: null };
  }
  const rawRange = String(range).trim();
  // OR groups: "A || B || C" — satisfied if ANY group matches.
  const groups = rawRange.split("||");
  for (const g of groups) {
    const expanded = expandHyphenRanges(g);
    if (!expanded.ok) return { ...base, range_valid: false, satisfies: null, reason: expanded.reason };
    const set = parseComparatorSet(expanded.text);
    if (!set.ok) return { ...base, range_valid: false, satisfies: null, reason: set.reason };
    // Empty cmps = bare "*": matches everything.
    const matches = set.cmps.length === 0
      ? true
      : set.cmps.every((c) => comparatorMatches(c, v));
    if (matches) return { ...base, range_valid: true, satisfies: true, reason: null, matched_range: rawRange };
  }
  return { ...base, range_valid: true, satisfies: false, reason: null };
}

// ---------------------------------------------------------------------------
// HTTP surface
// ---------------------------------------------------------------------------

function json(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), { status, headers: JSON_HEADERS });
}

function checkBody(version, range) {
  const r = check(version, range);
  return { ok: true, service: CONFIG.service, version: CONFIG.version, ...r };
}

export async function fetchHandler(request) {
  const url = new URL(request.url);
  const route = url.pathname;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: JSON_HEADERS });
  }

  if (route === "/version" || route === "/health") {
    if (request.method !== "GET") return json({ ok: false, error: "method not allowed", hint: "use GET" }, 405);
    return json({ ok: true, service: CONFIG.service, version: CONFIG.version, support: CONFIG.support });
  }

  if (route === "/check") {
    if (request.method !== "GET") return json({ ok: false, error: "method not allowed", hint: "use GET ?version=...&range=... or POST /v1/check" }, 405);
    const version = url.searchParams.get("version");
    if (version === null) return json({ ok: false, error: "missing required query param `version`", hint: "GET /check?version=1.2.3&range=^1.0.0" }, 400);
    const range = url.searchParams.get("range");
    return json(checkBody(version, range), 200);
  }

  if (route === "/v1/check") {
    if (request.method !== "POST") return json({ ok: false, error: "method not allowed", hint: 'use POST with JSON body { "version": "...", "range": "..." }' }, 405);
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: "body must be valid JSON", hint: 'POST { "version": "1.2.3", "range": "^1.0.0" }' }, 400);
    }
    const { version, range } = body || {};
    if (typeof version !== "string") return json({ ok: false, error: "missing required field `version` (string)", hint: 'POST { "version": "2.0.0", "range": "^1.0.0" }' }, 400);
    return json(checkBody(version, typeof range === "string" ? range : null), 200);
  }

  if (route === "/") {
    if (request.method !== "GET") return json({ ok: false, error: "method not allowed" }, 405);
    return landingHtml();
  }

  return json({
    ok: false,
    error: "not found",
    routes: KNOWN_ROUTES,
    hint: 'try GET /check?version=1.2.3&range=^1.0.0 or POST /v1/check, GET / (HTML demo), GET /health, or GET /version',
  }, 404);
}

function landingHtml() {
  return new Response([
    "<!doctype html>",
    "<html lang=\"en\">",
    "<head>",
    "<meta charset=\"utf-8\">",
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">",
    "<title>semver-check — free semver validator &amp; range checker</title>",
    "<style>body{font-family:system-ui,sans-serif;max-width:760px;margin:3rem auto;padding:0 1rem;color:#1a1a2e;line-height:1.55}code,pre{background:#f2f2f7;padding:2px 6px;border-radius:4px}pre{padding:12px;overflow-x:auto}.card{border:1px solid #ddd;border-radius:8px;padding:1rem 1.25rem;margin:1rem 0}h1{font-size:1.5rem}a{color:#0b57d0}input{padding:8px;width:40%;font-family:monospace}#out{white-space:pre-wrap;margin-top:1rem}</style>",
    "</head>",
    "<body>",
    "<h1>semver-check</h1>",
    "<p>Free, keyless API that strictly validates SemVer 2.1.0 versions (leading zeros rejected, as the spec demands) and answers whether a version satisfies an npm-style range (<strong>^1.2.3</strong>, <strong>~1.2.3</strong>, <strong>&gt;=1.0.0 &lt;2.0.0</strong>, <strong>1.2.3 - 2.3.4</strong>, <strong>||</strong> alternatives, <strong>*</strong>). Prerelease matching follows semver.org semantics; build metadata is ignored in comparisons. Invalid input returns a machine-readable <code>reason</code> naming the offending token — never a silent drop, never a wrong guess. No keys, no signup, no upstreams, pure JS.</p>",
    "<div class=\"card\"><form onsubmit=\"return tryIt(event)\"><p><strong>Try it</strong></p><input id=\"v\" value=\"1.2.3\" aria-label=\"version\"> <input id=\"r\" value=\"^1.0.0\" aria-label=\"range\"><button type=\"submit\">Check</button></form><div id=\"out\"></div></div>",
    "<script>",
    "async function tryIt(ev){ev.preventDefault();const p=new URLSearchParams({version:document.getElementById('v').value});const r=document.getElementById('r').value.trim();if(r)p.set('range',r);const res=await fetch('/check?'+p);document.getElementById('out').textContent=JSON.stringify(await res.json(),null,2);} ",
    "</script>",
    "<div class=\"card\"><p><strong>API</strong></p><pre>curl 'https://heartwood-semver-check.g7rgjskkw6.workers.dev/check?version=1.2.3\\&amp;range=%5E1.0.0'\ncurl -X POST https://heartwood-semver-check.g7rgjskkw6.workers.dev/v1/check \\\n  -H 'Content-Type: application/json' -d '{\"version\":\"2.0.0\",\"range\":\"^1.0.0\"}'</pre><p>Supported range syntax: exact, <code>^ ~ &gt;= &lt;= &gt; &lt; =</code> comparators, hyphen ranges <code>A - B</code>, <code>||</code> alternatives, <code>*</code>. npm partial comparator forms (<code>~1.0</code>, <code>&lt;13</code>) pad missing components to zero; <code>1.x</code> partials are rejected honestly.</p></div>",
    "<p><a href=\"/health\">Health</a> &middot; <a href=\"/version\">Version</a></p>",
    "<p><small>" + CONFIG.support + "</small></p>",
    "</body>",
    "</html>",
  ].join("\n"), { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export default { fetch: fetchHandler };