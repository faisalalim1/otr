/**
 * Background worker (review doc §7): outbox relay + pg-boss job handlers + schedules.
 * Runs as its own process from the same codebase as the API.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { PgBoss } from 'pg-boss';
import pino from 'pino';
import { WorkerModule } from './app.module.js';
import { loadConfig } from './config.js';
import { JobsService, QUEUES } from './modules/jobs/jobs.service.js';

const log = pino({ name: 'otr-worker' });

async function main() {
  const cfg = loadConfig();
  const ctx = await NestFactory.createApplicationContext(WorkerModule, { logger: ['error', 'warn', 'log'] });
  const jobs = ctx.get(JobsService);

  const boss = new PgBoss({ connectionString: cfg.DATABASE_URL, schema: 'pgboss' });
  boss.on('error', (err) => log.error({ err }, 'pg-boss error'));
  await boss.start();

  // Each queue retries with exponential backoff, then moves the job to its dead-letter queue.
  for (const name of QUEUES) {
    await boss.createQueue(`${name}.dlq`).catch(() => {});
    await boss.createQueue(name, { retryLimit: 5, retryDelay: 5, retryBackoff: true, deadLetter: `${name}.dlq` }).catch(() => {});
    await boss.work<Record<string, unknown>>(name, async (batch) => {
      for (const job of batch) {
        log.info({ queue: name, jobId: job.id }, 'job start');
        await jobs.handle(name, job.data ?? {});
      }
    });
  }
  await boss.schedule('refund.reconcile', '* * * * *'); // every minute: resolve UNKNOWN refunds
  await boss.schedule('tracking.poll', '*/30 * * * *'); // polling fallback for missed webhooks
  await boss.schedule('housekeeping', '30 19 * * *'); // 01:00 IST daily

  // Outbox relay: move committed events onto queues (singletonKey stops duplicates on relay retry).
  let stopping = false;
  const relay = async () => {
    while (!stopping) {
      try {
        const n = await jobs.relayBatch(async (queue, data, eventId) => {
          await boss.send(queue, data, { singletonKey: `${queue}:${eventId}` });
        });
        if (n === 0) await new Promise((r) => setTimeout(r, 1000));
      } catch (err) {
        log.error({ err }, 'outbox relay failed');
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  };
  void relay();
  log.info({ payment: cfg.PAYMENT_PROVIDER, courier: cfg.COURIER_PROVIDER }, 'worker started');

  const stop = async () => {
    stopping = true;
    log.info('worker stopping');
    await boss.stop({ graceful: true });
    await ctx.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  log.error({ err }, 'worker failed to start');
  process.exit(1);
});
