import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import type pg from 'pg';
import { loadConfig } from '../config.js';
import { createDb, createPool } from '../db/db.js';
import { CONFIG, DB, PG_POOL } from './tokens.js';

/** Global providers: config, Postgres pool and the Kysely instance. */
@Global()
@Module({
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig() },
    { provide: PG_POOL, inject: [CONFIG], useFactory: (cfg: ReturnType<typeof loadConfig>) => createPool(cfg.DATABASE_URL) },
    { provide: DB, inject: [PG_POOL], useFactory: (pool: pg.Pool) => createDb(pool) },
  ],
  exports: [CONFIG, PG_POOL, DB],
})
export class CoreModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onApplicationShutdown() {
    await this.pool.end();
  }
}
