import type { CourierGateway, PickupBooking, PickupRequest, TrackingScan } from './courier-gateway.js';

const BASE = 'https://apiv2.shiprocket.in/v1/external';
const TIMEOUT_MS = 15_000;

export interface WarehouseAddress {
  name: string;
  line1: string;
  city: string;
  state: string;
  pincode: string;
  phone: string;
}

/**
 * Shiprocket adapter for return pickups and tracking.
 * Status: written against Shiprocket's public API; needs a live check once API
 * credentials are available (README → Integrations). Until then use COURIER_PROVIDER=simulator.
 */
export class ShiprocketCourier implements CourierGateway {
  readonly code = 'SHIPROCKET' as const;
  private token: { value: string; expires: number } | null = null;

  constructor(
    private readonly email: string,
    private readonly password: string,
    private readonly warehouse: WarehouseAddress,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async auth(): Promise<string> {
    if (this.token && this.token.expires > Date.now()) return this.token.value;
    const res = await this.fetchImpl(`${BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: this.email, password: this.password }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Shiprocket login failed (${res.status})`);
    const json = (await res.json()) as { token: string };
    this.token = { value: json.token, expires: Date.now() + 8 * 24 * 3600 * 1000 }; // tokens last 10 days
    return json.token;
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${BASE}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await this.auth()}` },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => ({}))) as T & { message?: string };
    if (!res.ok) throw new Error(`Shiprocket ${path} failed (${res.status}): ${json.message ?? ''}`.trim());
    return json;
  }

  async isPickupServiceable(pincode: string): Promise<boolean> {
    const q = new URLSearchParams({ pickup_postcode: pincode, delivery_postcode: this.warehouse.pincode, weight: '0.5', is_return: '1', cod: '0' });
    const json = await this.call<{ data?: { available_courier_companies?: unknown[] } }>('GET', `/courier/serviceability/?${q}`);
    return (json.data?.available_courier_companies?.length ?? 0) > 0;
  }

  async createReturnPickup(req: PickupRequest): Promise<PickupBooking> {
    const order = await this.call<{ order_id: number; shipment_id: number }>('POST', '/orders/create/return', {
      order_id: req.returnNo,
      order_date: req.orderDate.toISOString().slice(0, 10),
      pickup_customer_name: req.pickup.name,
      pickup_address: req.pickup.line1,
      pickup_address_2: req.pickup.line2 ?? '',
      pickup_city: req.pickup.city,
      pickup_state: req.pickup.state,
      pickup_country: 'India',
      pickup_pincode: req.pickup.pincode,
      pickup_email: req.pickup.email,
      pickup_phone: req.pickup.phone,
      shipping_customer_name: this.warehouse.name,
      shipping_address: this.warehouse.line1,
      shipping_city: this.warehouse.city,
      shipping_state: this.warehouse.state,
      shipping_country: 'India',
      shipping_pincode: this.warehouse.pincode,
      shipping_phone: this.warehouse.phone,
      order_items: req.items.map((i) => ({ name: i.name, sku: i.sku, units: i.units, selling_price: i.sellingPrice })),
      payment_method: 'PREPAID',
      sub_total: req.subTotal,
      length: 20,
      breadth: 15,
      height: 10,
      weight: 0.5,
    });
    const awb = await this.call<{ response?: { data?: { awb_code?: string } } }>('POST', '/courier/assign/awb', {
      shipment_id: order.shipment_id,
      is_return: 1,
    });
    const awbCode = awb.response?.data?.awb_code;
    if (!awbCode) throw new Error('Shiprocket did not assign an AWB');
    const pickup = await this.call<{ response?: { pickup_scheduled_date?: string } }>('POST', '/courier/generate/pickup', {
      shipment_id: [order.shipment_id],
    });
    return {
      providerRef: String(order.order_id),
      providerShipmentId: String(order.shipment_id),
      awb: awbCode,
      scheduledFor: (pickup.response?.pickup_scheduled_date ?? new Date().toISOString()).slice(0, 10),
    };
  }

  async reschedulePickup(): Promise<{ scheduledFor: string }> {
    // Shiprocket re-attempts failed pickups automatically; we only record the new attempt.
    return { scheduledFor: new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10) };
  }

  async cancelPickup(booking: { providerRef: string }): Promise<void> {
    await this.call('POST', '/orders/cancel', { ids: [Number(booking.providerRef)] });
  }

  async track(awb: string): Promise<TrackingScan[]> {
    const json = await this.call<{
      tracking_data?: { shipment_track_activities?: Array<{ date: string; activity: string; location: string; 'sr-status-label'?: string }> };
    }>('GET', `/courier/track/awb/${encodeURIComponent(awb)}`);
    return (json.tracking_data?.shipment_track_activities ?? []).map((a) => ({
      providerStatus: a['sr-status-label'] ?? a.activity,
      description: a.activity,
      location: a.location ?? null,
      eventAt: new Date(`${a.date.replace(' ', 'T')}+05:30`),
    }));
  }
}
