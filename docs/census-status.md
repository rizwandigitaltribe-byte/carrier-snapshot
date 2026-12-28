# FMCSA census status

Checked **2026-12-28** against the live DOT Data Hub. Question asked: is the
FMCSA Company Census File (`az4n-8mr2`) down permanently?

## Verdict

**No — it is alive and still being refreshed, but most requests are throttled at
the source.** Every request has roughly a 1-in-3 chance of answering; the rest
return HTTP 429 (`too-many-requests`) or 503 (`service-unavailable`). Nothing was
removed, and the dataset is still updated daily.

Evidence collected in a ~30 minute window (2026-12-28, 14:00–14:30 UTC):

| Check | Result |
|---|---|
| `datahub.transportation.gov/api/views/az4n-8mr2.json` (metadata) | **200** — "Company Census File", `rowsUpdatedAt` **2026-12-28 08:38 UTC** |
| `data.transportation.gov/api/views/az4n-8mr2.json` (metadata) | **200** — same dataset, same `rowsUpdatedAt` |
| `count(*)` on the rows endpoint | **4,548,058** rows (all statuses) |
| Row queries, hub, 14 probes | 7 answered 200, the other 7 were 429 (plus 503s in earlier rounds) |
| Row queries, old portal, 14 probes | 4 answered 200, 8 were 429, one 503, one network error |
| Same query to both hosts in the same second | **frequently one 200 and the other 429/503** |
| With `DOT_APP_TOKEN` vs without | no difference — the token raises Socrata's own quota, not FMCSA's |
| Other hub datasets in the same window (`4y6x-dmck`, `m3ry-qcip`, `4wxs-vbns`, `kjg3-diqy`) | 15/16 answered 200 in 0.7–8 s |

The 429 and 503 bodies carry no detail: `{"message":"Too many requests",
"errorCode":"too-many-requests","data":{}}` and `{"message":"Service
unavailable","errorCode":"service-unavailable","data":{}}`.

`az4n-8mr2` is a **federated** dataset — Socrata proxies each query to FMCSA's
own server, which is where the limiting happens. That is why the throttle hits
even a token-authenticated request from a fresh IP, and why every other dataset
on the same host is fine.

### What *is* permanently gone: the CSV export

```
GET https://data.transportation.gov/api/views/az4n-8mr2/rows.csv?accessType=DOWNLOAD
410 {"code":"feature_deprecated","deprecatedAt":1791331200,"sunsetAt":1797897600,...}
```

`1791331200` = **2026-10-07**, `1797897600` = **2026-12-22**. The same 410 comes
back from `datahub.transportation.gov`: Socrata retired the
`/api/views/<id>/rows.csv?accessType=DOWNLOAD` endpoint platform-wide, so FMCSA has
not dropped the data. The SODA endpoints are unaffected:

- `…/resource/az4n-8mr2.json` — split tables, paging, `$where`, `$select` (what the app uses)
- `…/resource/az4n-8mr2.csv` — the same query with CSV output

### The old portal was not switched off

`data.transportation.gov` used to send `Deprecation` / `Sunset: Tue, 22 Dec 2026`
headers. That date has passed and the host still serves the same dataset ids — and
no longer sends either header. One response carried `X-SODA2-Data-Out-Of-Date:
true` (`Truth-Last-Modified: 2026-12-27 06:18 UTC`), so treat it as a failover
rather than the primary: the hub stays first.

### The app is still ingesting carriers

The active index held **2,254,186 rows** on 2026-12-28 with **258 carriers added
since 2026-12-20**, which is what a working daily delta looks like
(`scripts/sync-carrier-index.mjs` retries through the throttle).

## What changed in the code

The throttle is **per request**, not per host, so a second host is a real second
chance rather than a mirror of the same failure:

1. `lib/dot-api.ts` — `censusResources()` returns `[hub, portal]`.
2. `lib/soda.ts` — `sodaJsonAny(resources, params, opts)` tries each host in
   order and only backs off once all of them failed; a non-retryable status (400,
   404) is still thrown at once, because every host would answer the same way.
   `sodaCooldownAny(resources)` reports a cooldown only once *every* host is gated.
3. Every census reader now uses it: `/api/search`, `/api/carrier`,
   `/api/insurance` (owner lookup), `/api/health/dot`, `lib/admin/data.ts` and
   `lib/alerts.ts`.
4. `/api/health/dot` probes both hosts and returns `hosts[]` plus `answeredBy`, so
   a red card means "both hosts said no", not "the hub said no".
5. `lib/alerts.ts` used a bare `fetch()` that parsed the 429/503 JSON body as data
   and returned `null` — the daily check silently skipped watched carriers while
   the feed was throttled. It now goes through `sodaJsonAny`.
6. The four scripts (`sync-carrier-index`, `backfill-carrier-email`,
   `backfill-carrier-filters`, `find-missing-carriers`) call both hosts per retry
   round (`fetchAnyHost`) before waiting, instead of re-sending the same URL after
   a 30–180 s sleep.

## Alternates (verified 2026-12-28)

The census is the only source that carries *all* of these fields at once, but
several other FMCSA datasets on the same hub answer for parts of it and refresh
more often.

| Dataset | Id | Rows | Refreshed | Carries |
|---|---|---|---|---|
| SMS Input – Motor Carrier Census Information | `kjg3-diqy` | 2,137,932 | 2026-12-13 | `legal_name`, `dba_name`, addresses, `telephone`, `email_address`, `add_date`, `mcs150_date`, `nbr_power_unit`, `driver_total`, `carrier_operation`, `hm_flag`, `pc_flag`, fleet flags |
| Carrier – All With History (Motus) | `6eyk-hxee` | 1,860,604 | 2026-12-27 | `docket_number`, `dot_number` (zero-padded to 8), authority status per type plus pending/revocation flags, BIPD/cargo/bond, names, business + mailing address, phones/fax |
| Motus AuthHist – All With History | `yu5v-wbh6` | 1,175,719 | 2026-12-28 | `op_auth_type`, `op_auth_status`, `reason`, `status_change_date` per docket |
| Motus BOC3 – All With History | `6snj-ed7q` | 255,656 | 2026-12-28 | BOC-3 process agents |
| Motus RevokeSuspend – All With History | `wb4f-neki` | 70,749 | 2026-12-28 | revocation/suspension orders |
| Revocation – All With History | `sa6p-acbp` | — | 2026-12-28 | revocation history per docket |
| InsHist – All With History | `6sqe-dvqs` | — | 2026-12-28 | insurance policy history |
| Motor Carrier Registrations – Census Files | `4a2k-zf79` | — | 2018 | **dead** — 403, zero columns |

Notes on using them:

- `kjg3-diqy` is the closest substitute for the census list columns, but it has
  **no** `status_code`, `docket*`, `safety_rating`, `prior_revoke_flag`, cargo
  columns or `company_officer_1`, and it is not a superset: 2,137,932 rows against
  2,254,186 in the active index, and a Canadian carrier (DOT 8099973, Mississauga
  ON) that is in the index is absent. Expect 1–6 s per query and the occasional 503
  (3/4 in a quick sample).
- `6eyk-hxee` keys on the zero-padded DOT (`'03699972'`, not `'3699972'`) and on
  `docket_number` (`'MC012892'`); it covered 1,860,604 of 2,254,186 active DOTs, so
  carriers without a docket are missing.
- `SAFER` (already wired in `lib/safer.ts`) and FMCSA's QCMobile API
  (`mobile.fmcsa.dot.gov`, needs a free webKey) both return **403** from this
  development machine — FMCSA filters non-browser/foreign clients — so they could
  not be re-verified here. They are per-carrier lookups, not bulk feeds, and SAFER
  has no email or company officer.
- Never build on `/api/views/<id>/rows.csv?accessType=DOWNLOAD`; it returns 410.

## If the census goes quiet for good

1. Keep serving search from the carrier index — it already answers every Advanced
   filter and is refreshed daily (`docs/carrier-index.md`).
2. Point the sync at `kjg3-diqy` for the list columns and `6eyk-hxee` +
   `yu5v-wbh6` for docket/authority status. The mapping is field-for-field in the
   table above; `status_code` would have to come from the authority flags
   (`common_stat` / `contract_stat` / `broker_stat`), and safety rating, cargo and
   prior-revocation would be blank until a source is found.
3. `/api/carrier` and `/api/insurance` already merge the index, SAFER and the
   insurance tables, so detail cards degrade rather than break.
