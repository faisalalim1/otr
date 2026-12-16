import 'reflect-metadata';
import { pathToFileURL } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { Logger, type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { ErrorFilter } from './common/error.filter.js';
import { correlationId } from './common/correlation.middleware.js';
import { securityHeaders } from './common/security-headers.js';
import { serveWebApp } from './common/web-app.js';
import { loadConfig } from './config.js';

/** Builds the HTTP app (used by main and by the integration tests). */
export async function createApp(opts: { logger?: false } = {}): Promise<INestApplication> {
  const cfg = loadConfig();
  // rawBody keeps the exact bytes for webhook signature checks.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, ...(opts.logger === false ? { logger: false } : {}) });
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  // Single-container hosting: the API also serves the built web app (see web-app.ts).
  if (cfg.WEB_DIR) serveWebApp(app, cfg.WEB_DIR);
  app.use(securityHeaders(cfg.NODE_ENV === 'production'));
  app.use(correlationId);
  app.useBodyParser('json', { limit: '200kb' });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ErrorFilter());
  app.enableCors({ origin: cfg.CORS_ORIGIN.split(','), exposedHeaders: ['x-correlation-id', 'etag'] });
  app.enableShutdownHooks();
  return app;
}

// pathToFileURL so the check also matches on Windows (C:\\... vs file:///C:/...).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createApp()
    .then(async (app) => {
      const cfg = loadConfig();
      await app.listen(cfg.PORT);
      new Logger('Bootstrap').log(`API listening on http://localhost:${cfg.PORT}/api/v1`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
