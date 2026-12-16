import { Controller, Get, Inject } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { HealthResponse } from '@otr/contracts';
import type { AppConfig } from '../config.js';
import type { Database } from '../db/types.js';
import { CONFIG, DB } from '../common/tokens.js';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  @Get()
  async check(): Promise<HealthResponse> {
    let dbUp = false;
    try {
      await sql`select 1`.execute(this.db);
      dbUp = true;
    } catch {
      dbUp = false;
    }
    return {
      status: dbUp ? 'ok' : 'degraded',
      service: 'otr-api',
      version: this.cfg.version,
      db: dbUp ? 'up' : 'down',
      time: new Date().toISOString(),
    };
  }
}
