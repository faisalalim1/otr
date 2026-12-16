import { createHash } from 'node:crypto';
import { SHIPMENT_STATUS_RANK, type ShipmentStatus } from '@otr/contracts';

/** Provider status text → internal status. Unknown values are kept in the timeline but don't move status. */
const SHIPROCKET_MAP: Record<string, ShipmentStatus> = {
  'PICKUP SCHEDULED': 'CREATED',
  'PICKUP GENERATED': 'CREATED',
  'OUT FOR PICKUP': 'CREATED',
  'PICKUP EXCEPTION': 'FAILED_ATTEMPT',
  'PICKUP RESCHEDULED': 'FAILED_ATTEMPT',
  'PICKED UP': 'PICKED_UP',
  SHIPPED: 'IN_TRANSIT',
  'IN TRANSIT': 'IN_TRANSIT',
  'REACHED AT DESTINATION HUB': 'IN_TRANSIT',
  'OUT FOR DELIVERY': 'OUT_FOR_DELIVERY',
  DELIVERED: 'DELIVERED',
  'UNDELIVERED': 'FAILED_ATTEMPT',
  DELAYED: 'DELAYED',
  'RTO INITIATED': 'RTO',
  LOST: 'LOST',
};

export function normalizeStatus(provider: string, providerStatus: string): ShipmentStatus | null {
  const key = providerStatus.trim().toUpperCase().replace(/[_-]+/g, ' ');
  if (provider === 'SIMULATOR') {
    const s = key.replace(/ /g, '_') as ShipmentStatus;
    return s in SHIPMENT_STATUS_RANK ? s : null;
  }
  return SHIPROCKET_MAP[key] ?? null;
}

/** Exception statuses never replace the main status; they are shown alongside it. */
export const EXCEPTION_STATUSES: ReadonlySet<string> = new Set(['DELAYED', 'FAILED_ATTEMPT']);

/**
 * Decide what a tracking event does to the shipment (review doc §5, §8).
 * Main status only moves forward by rank; a late, lower-ranked event is kept in history only.
 */
export function applyTrackingEvent(
  current: { status: string; statusRank: number; lastEventAt: Date | null },
  event: { status: ShipmentStatus; eventAt: Date },
): { advance: boolean; exception: string | null | undefined } {
  if (EXCEPTION_STATUSES.has(event.status)) {
    const isLatest = !current.lastEventAt || event.eventAt >= current.lastEventAt;
    return { advance: false, exception: isLatest && current.status !== 'DELIVERED' ? event.status : undefined };
  }
  const rank = SHIPMENT_STATUS_RANK[event.status];
  if (rank > current.statusRank) return { advance: true, exception: null };
  return { advance: false, exception: undefined };
}

/** Dedupe key when the provider sends no event ID (review doc §8). */
export function trackingDedupeKey(provider: string, awb: string, providerStatus: string, eventAt: Date): string {
  return createHash('sha256')
    .update(`${provider}|${awb}|${providerStatus.trim().toUpperCase()}|${eventAt.toISOString()}`)
    .digest('hex');
}
