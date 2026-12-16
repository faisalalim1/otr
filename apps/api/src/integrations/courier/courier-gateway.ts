/** Courier port (ADR-007). Returns and tracking logic never talks to a courier directly. */
export interface PickupRequest {
  returnNo: string;
  orderNo: string;
  orderDate: Date;
  pickup: { name: string; line1: string; line2: string | null; city: string; state: string; pincode: string; phone: string; email: string };
  items: Array<{ sku: string; name: string; units: number; sellingPrice: string }>;
  subTotal: string;
}

export interface PickupBooking {
  providerRef: string;
  providerShipmentId: string | null;
  awb: string;
  scheduledFor: string; // YYYY-MM-DD
}

export interface TrackingScan {
  providerStatus: string;
  description: string | null;
  location: string | null;
  eventAt: Date;
}

export interface CourierGateway {
  readonly code: 'SIMULATOR' | 'SHIPROCKET';
  isPickupServiceable(pincode: string): Promise<boolean>;
  createReturnPickup(req: PickupRequest): Promise<PickupBooking>;
  reschedulePickup(booking: { providerRef: string; awb: string | null }): Promise<{ scheduledFor: string }>;
  cancelPickup(booking: { providerRef: string }): Promise<void>;
  track(awb: string): Promise<TrackingScan[]>;
}

export const COURIER = Symbol('COURIER');

export function tomorrow(timeZone = 'Asia/Kolkata', from = new Date()): string {
  const d = new Date(from.getTime() + 24 * 3600 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
