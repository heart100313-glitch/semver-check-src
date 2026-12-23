/**
 * Offline tests for semver-check (no network; deterministic pure JS).
 * Run: node --test worker/semver-check/test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG, check, fetchHandler } from "./index.js";

test("CONFIG version pin is 1.0.0 and self-consistent shape", () => {
  assert.equal(CONFIG.version, "1.0.0");
  assert.equal(CONFIG.service, "semver-check");
  assert.ok(CONFIG.support.includes("0x009E0c38Ba4bB50Be3c8142C493d18e14fCE9EE6"));
});

test("valid versions parse", () => {
  assert.equal(check("1.2.3").valid, true);
  assert.equal(check("0.0.0").valid, true);
  assert.equal(check("10.20.300").valid, true);
  assert.equal(check("1.0.0-alpha").valid, true);
  assert.equal(check("1.0.0-alpha.1").valid, true);
  assert.equal(check("1.0.0+build.5").valid, true);
  assert.equal(check("1.0.0-rc.1+exp.2").valid, true);
});

test("leading zeros are honestly rejected (semver numeric rule)", () => {
  const r = check("1.02.3");
  assert.equal(r.valid, false);
  assert.match(r.reason, /leading zero/);
  const r2 = check("01.2.3");
  assert.equal(r2.valid, false);
  assert.match(r2.reason, /leading zero/);
});

test("two-component and garbage versions rejected with reasons", () => {
  const r = check("1.2");
  assert.equal(r.valid, false);
  assert.match(r.reason, /missing components/);
  const g = check("abc");
  assert.equal(g.valid, false);
  const e = check("");
  assert.equal(e.valid, false);
  assert.match(e.reason, /empty/);
});

test("^ caret ranges: patch/minor/major windows + 0.x special cases", () => {
  assert.equal(check("1.2.4", "^1.0.0").satisfies, true);
  assert.equal(check("1.9.9", "^1.0.0").satisfies, true);
  assert.equal(check("2.0.0", "^1.0.0").satisfies, false);
  assert.equal(check("0.9.9", "^1.0.0").satisfies, false);
  assert.equal(check("1.2.3", "^1.2.3").satisfies, true);
  // ^0.2.3 := >=0.2.3 <0.3.0
  assert.equal(check("0.2.9", "^0.2.3").satisfies, true);
  assert.equal(check("0.3.0", "^0.2.3").satisfies, false);
  // ^0.0.3 := =0.0.3
  assert.equal(check("0.0.3", "^0.0.3").satisfies, true);
  assert.equal(check("0.0.4", "^0.0.3").satisfies, false);
});

test("~ tilde ranges: minor windows + 0.x special cases", () => {
  assert.equal(check("1.2.9", "~1.2.3").satisfies, true);
  assert.equal(check("1.3.0", "~1.2.3").satisfies, false);
  assert.equal(check("1.2.2", "~1.2.3").satisfies, false);
  // ~1.0 := >=1.0.0 <1.1.0 (missing minor -> 0)
  assert.equal(check("1.0.5", "~1.0").satisfies, true);
  // ~0.2 := >=0.2.0 <0.3.0 (npm semantics)
  assert.equal(check("0.2.3", "~0.2").satisfies, true);
  assert.equal(check("0.3.0", "~0.2").satisfies, false);
  // ~0.0.3 := =0.0.3
  assert.equal(check("0.0.3", "~0.0.3").satisfies, true);
  assert.equal(check("0.0.4", "~0.0.3").satisfies, false);
});

test("comparison operators and AND sets", () => {
  assert.equal(check("2.0.0", ">=1.0.0 <2.0.0").satisfies, false);
  assert.equal(check("1.9.9", ">=1.0.0 <2.0.0").satisfies, true);
  assert.equal(check("1.0.0", ">=1.0.0 <2.0.0").satisfies, true);
  assert.equal(check("0.9.9", ">=1.0.0 <2.0.0").satisfies, false);
  assert.equal(check("1.2.3", ">1.2.3").satisfies, false);
  assert.equal(check("1.2.4", ">1.2.3").satisfies, true);
  assert.equal(check("1.2.3", "<=1.2.3").satisfies, true);
  assert.equal(check("1.2.3", "=1.2.3").satisfies, true);
});

test("hyphen ranges are inclusive at both ends", () => {
  assert.equal(check("1.2.3", "1.0.0 - 2.0.0").satisfies, true);
  assert.equal(check("2.0.0", "1.0.0 - 2.0.0").satisfies, true);
  assert.equal(check("2.0.1", "1.0.0 - 2.0.0").satisfies, false);
  assert.equal(check("0.9.9", "1.0.0 - 2.0.0").satisfies, false);
});

test("OR groups: any group match satisfies", () => {
  assert.equal(check("1.2.3", "^1.0.0 || ^2.0.0").satisfies, true);
  assert.equal(check("2.5.0", "^1.0.0 || ^2.0.0").satisfies, true);
  assert.equal(check("3.0.0", "^1.0.0 || ^2.0.0").satisfies, false);
});

test("wildcards: bare * matches everything; partial x-forms rejected honestly", () => {
  assert.equal(check("9.9.9", "*").satisfies, true);
  assert.equal(check("0.0.1", "*").satisfies, true);
  const px = check("1.2.3", "1.x");
  assert.equal(px.range_valid, false);
  assert.match(px.reason, /partial forms/);
  const pm = check("1.2.3", "1.2");
  // "1.2" is a VALID npm partial form: exact 1.2 -> =1.2.0 (1.2.3 does NOT satisfy it)
  assert.equal(pm.range_valid, true);
  assert.equal(pm.satisfies, false);
  assert.equal(check("1.2.0", "1.2").satisfies, true);
});

test("prerelease semantics: only same-tuple comparators match prereleases", () => {
  // semver.org: 1.0.0-alpha never satisfies >=1.0.0 (different tuple, no prerelease in comparator)
  assert.equal(check("1.0.0-alpha", ">=1.0.0").satisfies, false);
  assert.equal(check("1.0.0-alpha", "^1.0.0").satisfies, false);
  // but a comparator naming the prerelease on the same tuple does match
  assert.equal(check("1.0.0-alpha", ">=1.0.0-alpha").satisfies, true);
  assert.equal(check("1.0.0-alpha.2", ">=1.0.0-alpha").satisfies, true);
  assert.equal(check("1.0.0-alpha", ">=1.0.0-alpha.2").satisfies, false);
  // prerelease ordering: alpha < alpha.1 < beta < alpha.beta is NOT valid order reasoning;
  // check the classic chain: 1.0.0-alpha.1 < 1.0.0-alpha.2 < 1.0.0-beta < 1.0.0-beta.2 < 1.0.0-rc.1 < 1.0.0
  assert.equal(check("1.0.0-beta", ">1.0.0-alpha.2").satisfies, true);
  assert.equal(check("1.0.0-beta.2", ">1.0.0-beta").satisfies, true);
  assert.equal(check("1.0.0-rc.1", ">1.0.0-beta.2").satisfies, true);
  assert.equal(check("1.0.0", ">1.0.0-rc.1").satisfies, true);
  // numeric identifiers compare numerically, not lexicographically
  assert.equal(check("1.0.0-alpha.10", ">1.0.0-alpha.2").satisfies, true);
});

test("build metadata is ignored in comparisons but reported", () => {
  assert.equal(check("1.0.0+build.1", "=1.0.0").satisfies, true);
  assert.equal(check("1.0.0+a", "=1.0.0+b").satisfies, true);
  const r = check("1.0.0+exp.2");
  assert.equal(r.valid, true);
  assert.equal(r.build, "exp.2");
});

test("invalid range reports range_valid:false with honest reason", () => {
  const r = check("1.2.3", "not a range");
  assert.equal(r.valid, true);
  assert.equal(r.range_valid, false);
  assert.match(r.reason, /cannot parse comparator "not"/);
});

test("partial comparator forms pad missing components to zero (npm semantics)", () => {
  assert.equal(check("1.0.5", "~1.0").satisfies, true);
  assert.equal(check("1.1.0", "~1.0").satisfies, false);
  assert.equal(check("0.2.3", "~0.2").satisfies, true);
  assert.equal(check("0.3.0", "~0.2").satisfies, false);
  assert.equal(check("1.5.0", ">=1").satisfies, true);
  assert.equal(check("0.9.0", ">=1").satisfies, false);
  const rx = check("1.2.3", "1.x");
  assert.equal(rx.range_valid, false);
  assert.match(rx.reason, /partial forms/);
});

test("version-only check reports satisfies:null", () => {
  const r = check("1.2.3");
  assert.equal(r.valid, true);
  assert.equal(r.satisfies, null);
  assert.equal(r.reason, null);
});

test("HTTP: GET /check valid + invalid shapes", async () => {
  const res = await fetchHandler(new Request("https://x.dev/check?version=1.2.3&range=^1.0.0"));
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.ok, true);
  assert.equal(j.valid, true);
  assert.equal(j.satisfies, true);

  const bad = await fetchHandler(new Request("https://x.dev/check?version=1.02.3"));
  assert.equal(bad.status, 200);
  const bj = await bad.json();
  assert.equal(bj.valid, false);
  assert.match(bj.reason, /leading zero/);

  const missing = await fetchHandler(new Request("https://x.dev/check"));
  assert.equal(missing.status, 400);
});

test("HTTP: POST /v1/check + method guards + 404 + /version + /health", async () => {
  const post = await fetchHandler(new Request("https://x.dev/v1/check", {
    method: "POST",
    body: JSON.stringify({ version: "2.0.0", range: "^1.0.0" }),
  }));
  assert.equal(post.status, 200);
  const pj = await post.json();
  assert.equal(pj.satisfies, false);

  const noVer = await fetchHandler(new Request("https://x.dev/v1/check", { method: "POST", body: "{}" }));
  assert.equal(noVer.status, 400);

  const wrongMethod = await fetchHandler(new Request("https://x.dev/check", { method: "POST" }));
  assert.equal(wrongMethod.status, 405);

  const nf = await fetchHandler(new Request("https://x.dev/nope"));
  assert.equal(nf.status, 404);

  const v = await fetchHandler(new Request("https://x.dev/version"));
  const vj = await v.json();
  assert.equal(vj.version, "1.0.0");

  const h = await fetchHandler(new Request("https://x.dev/health"));
  assert.equal(h.status, 200);

  const opts = await fetchHandler(new Request("https://x.dev/check", { method: "OPTIONS" }));
  assert.equal(opts.status, 204);
});

test("landing page carries the funding wallet (K-0295)", async () => {
  const res = await fetchHandler(new Request("https://x.dev/"));
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("0x009E0c38Ba4bB50Be3c8142C493d18e14fCE9EE6"));
});

test("real-world npm corpus spot-checks (node-semver reference behaviors)", () => {
  // ^ ranges on the 0.x boundary, and >=1 <2 style guards
  assert.equal(check("1.2.3", "^1.2.3").satisfies, true);
  assert.equal(check("1.2.3", "^1.2.4").satisfies, false);
  assert.equal(check("12.3.4", ">=10.0.0 <13").satisfies, true); // "<13" pads to <13.0.0
  assert.equal(check("13.0.0", ">=10.0.0 <13").satisfies, false);
  assert.equal(check("1.0.0", "1.0.0 - 1.0.0").satisfies, true);
});