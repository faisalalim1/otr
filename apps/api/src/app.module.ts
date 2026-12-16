import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CoreModule } from './common/core.module.js';
import { AuthGuard, Public } from './common/auth.js';
import { HealthController } from './health/health.controller.js';
import { DomainModule } from './modules/domain.module.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { CustomerController } from './modules/customer.controller.js';
import { AdminController } from './modules/admin.controller.js';
import { FilesController, WebhooksController } from './modules/webhooks.controller.js';
import { PublicController } from './modules/public.controller.js';
import { ShopAdminController, ShopController } from './modules/shop/shop.controller.js';
import { StaffToolsController } from './modules/staff/staff-tools.controller.js';

// Health is public (load balancers and the web app's status page call it).
Public()(HealthController);

/** HTTP application: customer (/me), staff (/admin), webhooks and auth. */
@Module({
  imports: [CoreModule, DomainModule],
  controllers: [HealthController, AuthController, PublicController, ShopController, ShopAdminController, CustomerController, AdminController, StaffToolsController, WebhooksController, FilesController],
  providers: [{ provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}

/** Worker process: same domain services, no HTTP. */
@Module({ imports: [CoreModule, DomainModule] })
export class WorkerModule {}
