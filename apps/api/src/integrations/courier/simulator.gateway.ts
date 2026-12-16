import { randomBytes } from 'node:crypto';
import type { Db } from '../../common/db-helpers.js';
import { tomorrow, type CourierGateway, type PickupBooking, type PickupRequest } from './courier-gateway.js';

/**
 * Courier simulator: books pickups instantly; tracking events are pushed by staff/testers
 * from the admin simulator panel (POST /admin/simulator/courier-events).
 * PIN codes listed in serviceable_pincodes with pickup_available=false are refused.
 */
export class SimulatorCourier implements CourierGateway {
  readonly code = 'SIMULATOR' as const;
  constructor(private readonly db: Db) {}

  async isPickupServiceable(pincode: string): Promise<boolean> {
    const row = await this.db.selectFrom('serviceable_pincodes').select('pickup_available').where('pincode', '=', pincode).executeTakeFirst();
    return row?.pickup_available ?? true;
  }

  async createReturnPickup(req: PickupRequest): Promise<PickupBooking> {
    const id = randomBytes(4).toString('hex').toUpperCase();
    return { providerRef: `SIMPU-${req.returnNo}-${id}`, providerShipmentId: null, awb: `SIMR${id}`, scheduledFor: tomorrow() };
  }

  async reschedulePickup(): Promise<{ scheduledFor: string }> {
    return { scheduledFor: tomorrow() };
  }

  async cancelPickup(): Promise<void> {}

  async track(): Promise<[]> {
    return [];
  }
}
