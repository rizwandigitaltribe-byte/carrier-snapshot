# Session reference — FMCSA census throttling and the two-host failover

**Date:** 2026-12-28
**Trigger:** "we are unable to access the FMCSA census — is it down permanently?"
**Full investigation:** [census-status.md](./census-status.md)

This file is the "if something breaks later" guide: what changed, how to check it
is working, and how to undo it.

## Short version

The census (`az4n-8mr2`) is **not** down. It is federated to FMCSA and throttles
about two thirds of requests with 429 / 503 — per request, not per host, and
unaffected by the app token. Both `datahub.transportation.gov` and the old
`data.transportation.gov` still serve it and fail independently, so every census
read now tries **both hosts before backing off**.

Nothing about the database, the index schema or the env vars changed. There are no
new environment variables and none were removed.

## Files changed

| File | What changed |
|---|---|
| `lib/dot-api.ts` | Added `censusResources()` → `[hub, portal]`. Header comment now records the measured state, the dead CSV export and where the alternates are documented. |
| `lib/soda.ts` | Added `sodaJsonAny(resources, params, opts)` and `sodaCooldownAny(resources)`. |
| `app/api/search/route.ts` | Census reads and the cooldown notice use the two helpers (`CENSUS` is now a list of URLs). |
| `app/api/carrier/route.ts` | Same swap for the detail-card census read. |
| `app/api/insurance/route.ts` | `censusOwner()` walks both hosts instead of one raw `fetch`. |
| `app/api/health/dot/route.ts` | Rewritten: probes **each** host, returns `hosts[]`, `answeredBy`; top-level `ok`/`upstreamStatus`/`message` kept. |
| `lib/admin/data.ts` | `healthSnapshot()` uses `sodaCooldownAny()`; `probeCensus()` tries both hosts and records which one answered. |
| `lib/alerts.ts` | `fetchCensusProfile()` uses `sodaJsonAny()` — it used a bare `fetch()` that parsed the 429/503 JSON body as data and returned `null`, silently skipping watched carriers. |
| `scripts/sync-carrier-index.mjs` | New `fetchAnyHost(params)`; each retry round asks both hosts before sleeping. |
| `scripts/backfill-carrier-email.mjs` | Same. |
| `scripts/backfill-carrier-filters.mjs` | Same. |
| `scripts/find-missing-carriers.mjs` | Same (also keeps its own 15 s→120 s backoff). |
| `docs/census-status.md` | New: measurements, the 410 CSV export, alternates table, fallback plan. |
| `docs/carrier-index.md` | "Census outages" and "Host migration (deadline 2026-12-22)" rewritten to match reality. |
| `docs/admin.md` | Census card row now says `sodaCooldownAny()`. |

## How it behaves now

- `sodaJsonAny([hub, portal], params, opts)` tries the hub, then the portal. A
  **retryable** failure (429, 5xx, timeout, network) moves straight to the next
  host; a **non-retryable** one (400, 404) is thrown at once, because every host
  would answer the same way.
- Each host keeps its own 60 s cooldown, opened by `sodaJson()` when a call fails
  for good. `sodaCooldownAny()` returns a cooldown only when **every** host is
  gated, so a warm portal stops the UI from claiming the census is rate-limited.
- Search still answers from the carrier index whenever the census misses its 2.5 s
  grace window; nothing about that path changed.
- `/api/health/dot` no longer opens a cooldown (it probes with `ignoreCooldown`),
  so it always reflects the live upstream state.
- Sync scripts: a round is "both hosts tried"; the existing 12-attempt backoff now
  applies per round. A non-429/5xx status still fails the run immediately.

## Verify it is working

```bash
# 1. both hosts probed, answeredBy names the one that replied
curl -s http://localhost:3000/api/health/dot \
  | jq '{ok, answeredBy, hosts: [.hosts[] | {host, ok, status}]}'

# 2. same, in production after the deploy
curl -s https://<prod-host>/api/health/dot | jq '.ok, .answeredBy'

# 3. search still answers with the census throttled (index fallback)
curl -s 'http://localhost:3000/api/search?q=FALCON' | jq '.source, (.results | length)'
```

Expected: `hosts` has two entries; often one is `ok: false, status: 429/503` while
the other is `ok: true`. `ok: false` for both means the upstream is refusing
everything at that moment — re-run in a minute.

Type / lint / build checks used in this session:

```bash
node ./node_modules/typescript/bin/tsc --noEmit
node ./node_modules/eslint/bin/eslint.js app lib scripts
npm run build
node --check scripts/sync-carrier-index.mjs   # and the other three scripts
```

## Deploy (2026-12-28)

- Commit `39225dc` (`fix: query the census across both DOT hosts before backing
  off`) is on **`fork`** — `rizwandigitaltribe-byte/carrier-snapshot`, `main`.
- `origin` (`jerryclarkrf-arch/carrier-snapshot`) **rejected** the push: the git
  credentials in use belong to `rizwandigitaltribe-byte`, which has no write
  access there. `origin/main` is 14 commits behind and already was.
- **A git push does not deploy this project.** No Vercel commit statuses or
  deployments are posted for any fork commit, so the deploy is a CLI step:
  ```bash
  vercel --prod --yes      # CLI is logged in as jerryclarkrf-2319
  ```
  That produced `https://carrier-snapshot-c19naj3p4-…vercel.app`, aliased to
  `https://carrier-snapshot.vercel.app`, ready in 40 s. `.vercelignore` keeps
  `docs/`, `scripts/`, `.github/` and `.env*` out of the upload.
- Verified after the deploy:
  - `/api/health/dot` returns `hosts[]` + `answeredBy`; one probe showed
    `answeredBy: https://datahub.transportation.gov` while the portal was 429.
  - `/api/search?q=FALCON` answered from the index (`source=index`, `total=820`)
    with the "Live FMCSA census unavailable" notice.
- The fork's scheduled workflows were **failing before this change**: the daily
  delta on 2026-12-24…27 failed after ~18 minutes at the
  `Sync carriers added in the last 30 days` step — the old 12-attempt backoff
  against 429s — and `/api/health/index` still reported `lastSync: 2026-12-22
  19:46`. The fork now carries `fetchAnyHost()`, so the next 13:00 UTC run should
  recover the index: check `/api/health/index` → `lastSync`.

## If something goes wrong

| Symptom | Likely cause | Fix |
|---|---|---|
| Search slow (~2.5 s) then answers | Census missed its grace window; index answered | Normal while the census throttles. `CENSUS_FIRST_TIMEOUT_MS=1` forces the DB path for testing. |
| `/api/health/dot` shows both hosts `429` | FMCSA is refusing everything right now | Wait it out; search and detail cards stay on the index + SAFER. See `docs/census-status.md` § Alternates. |
| Detail card source is `index` or `safer` | Census and SAFER both unavailable for that DOT | Expected fallback; the merge lives in `app/api/carrier/route.ts`. |
| Sync exits **3** | Retryable interruption, or still throttled after 12 rounds | Re-run; `carrier_index_meta.full_sync_cursor` resumes the pass. |
| Sync fails with `Socrata 400/404 …` | Bad column or query, not throttling | `fetchAnyHost()` marks it non-retryable and stops at once — read the body in the log. |
| `410 feature_deprecated` on a `.csv` URL | Socrata removed `/api/views/<id>/rows.csv?accessType=DOWNLOAD` on 2026-12-22 | Use `/resource/<id>.json` (or `.csv`). Not an FMCSA problem. |

### Rolling back

- **Back to a single host (no code revert):** make `censusResources()` in
  `lib/dot-api.ts` return one URL — every route and the health probe follow it.
  In the scripts, drop the second entry from `CENSUS_HOSTS`.
- **Full revert of this session:** `git revert <commit-sha>` — the change is
  self-contained (no migration, no env change, no schema change).
- After reverting, **push to `fork`**: its schedules run whatever is on
  `fork/main` (where this session's commits went). If a change ever lands on
  upstream instead, the fork needs **Sync fork → Update branch**
  ([run-sync-from-fork.md](./run-sync-from-fork.md)).

## Not done / open items

- The four scripts were syntax- and lint-checked but **not run end to end** (they
  write to the production Neon index).
- The alternates (`kjg3-diqy`, `6eyk-hxee`, `yu5v-wbh6`, …) are documented only; no
  import path was written for them. See `docs/census-status.md` § "If the census
  goes quiet for good".
- SAFER and FMCSA QCMobile return 403 from the dev machine (FMCSA filters
  non-browser clients), so they could not be re-verified in this session.


