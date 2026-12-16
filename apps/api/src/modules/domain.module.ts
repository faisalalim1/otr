import { Module } from '@nestjs/common';
import { CONFIG, DB } from '../common/tokens.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../common/db-helpers.js';
import { IdempotencyService } from '../common/idempotency.js';
import { RateLimiter } from '../common/rate-limit.js';
import { StaffToolsService } from './staff/staff-tools.service.js';
import { ShopService } from './shop/shop.service.js';
import { COURIER } from '../integrations/courier/courier-gateway.js';
import { SimulatorCourier } from '../integrations/courier/simulator.gateway.js';
import { ShiprocketCourier } from '../integrations/courier/shiprocket.gateway.js';
import { PAYMENT_GATEWAYS, type PaymentGateways } from '../integrations/payments/payment-gateway.js';
import { FakeGateway } from '../integrations/payments/fake.gateway.js';
import { RazorpayGateway } from '../integrations/payments/razorpay.gateway.js';
import { OrdersService } from './orders/orders.service.js';
import { ReturnsService } from './returns/returns.service.js';
import { WarehouseService } from './warehouse/warehouse.service.js';
import { RefundsService } from './refunds/refunds.service.js';
import { PickupsService } from './pickups/pickups.service.js';
import { TrackingService } from './tracking/tracking.service.js';
import { NotificationsService } from './notifications/notifications.service.js';
import { PaymentsService } from './payments/payments.service.js';
import { UploadsService } from './uploads/uploads.service.js';
import { JobsService } from './jobs/jobs.service.js';

const services = [
  IdempotencyService,
  RateLimiter,
  StaffToolsService,
  OrdersService,
  ReturnsService,
  WarehouseService,
  RefundsService,
  PickupsService,
  TrackingService,
  NotificationsService,
  PaymentsService,
  UploadsService,
  JobsService,
  ShopService,
];

/** All domain services and provider adapters; shared by the API and the worker. */
@Module({
  providers: [
    ...services,
    {
      provide: PAYMENT_GATEWAYS,
      inject: [CONFIG, DB],
      useFactory: (cfg: AppConfig, db: Db): PaymentGateways => ({
        FAKE: new FakeGateway(db),
        RAZORPAY: cfg.RAZORPAY_KEY_ID && cfg.RAZORPAY_KEY_SECRET ? new RazorpayGateway(cfg.RAZORPAY_KEY_ID, cfg.RAZORPAY_KEY_SECRET) : null,
      }),
    },
    {
      provide: COURIER,
      inject: [CONFIG, DB],
      useFactory: (cfg: AppConfig, db: Db) =>
        cfg.COURIER_PROVIDER === 'shiprocket'
          ? new ShiprocketCourier(cfg.SHIPROCKET_EMAIL!, cfg.SHIPROCKET_PASSWORD!, {
              name: cfg.WAREHOUSE_NAME,
              line1: cfg.WAREHOUSE_LINE1,
              city: cfg.WAREHOUSE_CITY,
              state: cfg.WAREHOUSE_STATE,
              pincode: cfg.WAREHOUSE_PINCODE,
              phone: cfg.WAREHOUSE_PHONE,
            })
          : new SimulatorCourier(db),
    },
  ],
  exports: [...services, PAYMENT_GATEWAYS, COURIER],
})
export class DomainModule {}
