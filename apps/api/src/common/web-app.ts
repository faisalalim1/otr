import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import type { NestExpressApplication } from '@nestjs/platform-express';

/**
 * Serves the built web app from the API process, for hosts that give us a single
 * container (set WEB_DIR to the folder holding index.html). With Docker Compose the
 * web app is served by nginx instead and WEB_DIR stays unset.
 *
 * Must be registered before the API's own security headers: those forbid loading
 * any resource and any caching, which is right for JSON but would blank the site.
 */
export function serveWebApp(app: NestExpressApplication, webDir: string): void {
  const root = path.resolve(webDir);
  const pageHeaders = (res: Response) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  };

  app.useStaticAssets(root, {
    index: false,
    setHeaders: (res: Response, file: string) => {
      pageHeaders(res);
      // Vite puts a content hash in every file name under assets/, so those never change.
      const hashed = file.includes(`${path.sep}assets${path.sep}`);
      res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });

  // Single-page app: any other page address serves index.html so client routes work on refresh.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const isPage = (req.method === 'GET' || req.method === 'HEAD') && !req.path.startsWith('/api/') && req.path !== '/api';
    if (!isPage) return next();
    if (path.extname(req.path)) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    pageHeaders(res);
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(root, 'index.html'));
  });
}
