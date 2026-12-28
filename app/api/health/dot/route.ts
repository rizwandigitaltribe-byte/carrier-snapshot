import { NextResponse } from 'next/server';
import { asSodaError, sodaCooldownAny, sodaJson } from '@/lib/soda';
import { DATA_HUB, censusResources } from '@/lib/dot-api';

export const dynamic = 'force-dynamic';

const CENSUS = censusResources();

interface HostProbe {
  host: string;
  ok: boolean;
  ms: number;
  rows?: number;
  status?: number;
  retryable?: boolean;
  requestId?: string | null;
  message?: string;
}

/**
 * "Is the FMCSA census feed alive?" probe. Open this in a browser: a 429 or
 * timeout here means the throttling is upstream at DOT / FMCSA, not something a
 * new deploy can fix.
 *
 * `az4n-8mr2` is a *federated* dataset (flags: federated,
 * internalToPublicFederatedView), so Socrata proxies each query to FMCSA's own
 * server. App tokens raise Socrata's own limits but cannot help there, which is
 * why `tokenConfigured: true` can still sit next to `upstreamStatus: 429`.
 *
 * Each host is probed separately: the throttle is per request, so the hub and the
 * old portal disagree inside the same second (see docs/census-status.md). `ok`
 * is true when any host answered and `answeredBy` names it. The probe bypasses
 * the cooldown gate so it always reports the live state.
 */
export async function GET() {
  const started = Date.now();
  const tokenConfigured = Boolean(process.env.DOT_APP_TOKEN);

  const probe = async (resource: string): Promise<HostProbe> => {
    const at = Date.now();
    const host = new URL(resource).origin;
    try {
      const rows = await sodaJson<unknown[]>(
        resource,
        { $limit: '1', $select: 'dot_number' },
        { attempts: 1, timeoutMs: 6000, ignoreCooldown: true }
      );
      return { host, ok: true, ms: Date.now() - at, rows: Array.isArray(rows) ? rows.length : 0 };
    } catch (e) {
      const err = asSodaError(e);
      return {
        host,
        ok: false,
        ms: Date.now() - at,
        status: err.status,
        retryable: err.retryable,
        requestId: err.requestId,
        message: err.message,
      };
    }
  };

  const hosts = await Promise.all(CENSUS.map(probe));
  const answered = hosts.find((probe) => probe.ok) ?? null;
  const primary = hosts[0];

  const payload: Record<string, unknown> = {
    ok: answered !== null,
    ms: Date.now() - started,
    tokenConfigured,
    host: DATA_HUB,
    answeredBy: answered?.host ?? null,
    hosts,
    cooldown: sodaCooldownAny(CENSUS),
  };

  if (answered) {
    payload.rows = answered.rows ?? 0;
  } else {
    payload.upstreamStatus = primary.status;
    payload.retryable = primary.retryable;
    payload.requestId = primary.requestId;
    payload.message = primary.message;
  }

  return NextResponse.json(payload);
}
