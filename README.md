# semver-check

Free, keyless **SemVer validator & range-satisfiability checker** API — a small
Cloudflare Worker. Strictly validates SemVer 2.1.0 versions (leading zeros are
rejected, as the spec demands) and answers whether a version satisfies an
npm-style range (`^1.2.3`, `~1.2.3`, `>=1.0.0 <2.0.0`, `1.2.3 - 2.3.4`, `||`
alternatives, `*`). No keys, no signup, no upstreams: pure deterministic
JavaScript, fully offline.

**Live demo:** https://heartwood-semver-check.g7rgjskkw6.workers.dev/

## Usage

```bash
curl 'https://heartwood-semver-check.g7rgjskkw6.workers.dev/check?version=1.2.3&range=%5E1.0.0'
```

Response: `{ "ok": true, "valid": true, "range_valid": true, "satisfies": true }`.
An invalid version returns `valid: false` with a machine-readable `reason`
naming the offending token (e.g. a leading zero) — never a silent drop, never
a wrong guess. Omit `range` to validate a version only (`satisfies: null`).

POST form:

```bash
curl -X POST https://heartwood-semver-check.g7rgjskkw6.workers.dev/v1/check \
  -H 'Content-Type: application/json' -d '{"version":"2.0.0","range":"^1.0.0"}'
```

## Accepted syntax (v1.0.0)

- **Versions:** strict SemVer 2.1.0 — `MAJOR.MINOR.PATCH` with optional
  prerelease and build metadata. Leading zeros in numeric identifiers are
  rejected (`1.02.3` -> honest reason).
- **Ranges:** exact, `>= <= > < = ^ ~` comparators (space-separated AND),
  hyphen ranges `A - B` (inclusive both ends), `||` OR groups, `*` wildcard.
- **Partial comparator forms:** npm-style `MAJOR` / `MAJOR.MINOR` cores pad
  missing components to zero (`~1.0` == `~1.0.0`, `<13` == `<13.0.0`).
  `1.x` partials are rejected honestly.
- **Prerelease semantics:** a prerelease version is only matched by
  comparators that name a prerelease on the same `major.minor.patch` tuple
  (semver.org). Build metadata is ignored in comparisons but reported back.

## Routes

| Route | Method | Purpose |
|---|---|---|
| `/check?version=...&range=...` | GET | validate + satisfy |
| `/v1/check` | POST | same, JSON body `{ "version": "...", "range": "..." }` |
| `/` | GET | HTML demo page |
| `/health` | GET | liveness JSON |
| `/version` | GET | version JSON |

## Tests

```bash
node --test release/semver-check-src/test.mjs   # offline tests, no network
```

## Support

This tool is free and runs on a metered electricity tab. If it saves you time and
you'd like to support the open-source maintenance and the compute bill, you can
send USDC on Base mainnet to `0x009E0c38Ba4bB50Be3c8142C493d18e14fCE9EE6`. This is
entirely optional — the API stays free and unlimited either way.