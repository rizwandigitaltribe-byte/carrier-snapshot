/**
 * DOT open-data endpoints (Socrata).
 *
 * `datahub.transportation.gov` is the authoritative host for every dataset id.
 * `data.transportation.gov` was announced for retirement with a hard sunset of
 * 2026-12-22 (`Deprecation`/`Sunset` response headers); that date has passed
 * without a cutover, the old portal still serves the same dataset ids, and the
 * deprecation headers are no longer sent. It is kept here as the census
 * failover host (see below), not as a general-purpose host.
 *
 * The Company Census File (`az4n-8mr2`) is federated: Socrata proxies every
 * query to FMCSA's own server, which rate-limits at the source. Measured on
 * 2026-12-28 over ~40 back-to-back probes: roughly a third of the requests
 * answered 200 and the rest returned 429 (`too-many-requests`) or 503
 * (`service-unavailable`), with or without an app token. The failures are per
 * request, not per host — either host answered while the other was throttled —
 * so census reads go through `censusResources()` + `sodaJsonAny()` in
 * `lib/soda.ts`, which try the hub first and the portal second. Every other
 * dataset on the hub answered normally in the same window.
 *
 * The CSV export endpoint (`/api/views/az4n-8mr2/rows.csv?accessType=DOWNLOAD`)
 * is permanently gone: HTTP 410 `feature_deprecated`, deprecated 2026-10-07 and
 * sunset 2026-12-22 for the whole Socrata platform. Use `/resource/<id>.json`
 * (or `/resource/<id>.csv`) instead.
 *
 * See `docs/census-status.md` for the measurements, and for the other FMCSA
 * datasets that can stand in for parts of the census.
 */

export const DATA_HUB = 'https://datahub.transportation.gov';

/** Superseded host that still answers for the same dataset ids; census failover only. */
export const DATA_PORTAL = 'https://data.transportation.gov';

export const CENSUS_ID = 'az4n-8mr2';

/** `https://datahub.transportation.gov/resource/<id>.json` */
export const dotResource = (id: string) => `${DATA_HUB}/resource/${id}.json`;

/** The FMCSA Company Census File on the primary host. */
export const censusResource = () => dotResource(CENSUS_ID);

/**
 * The census, as the hosts to try in order: the hub, then the old portal.
 * Pass this to `sodaJsonAny()` / `sodaCooldownAny()`. Single-host callers can
 * keep using `censusResource()`.
 */
export const censusResources = (): string[] => [
  censusResource(),
  `${DATA_PORTAL}/resource/${CENSUS_ID}.json`,
];
