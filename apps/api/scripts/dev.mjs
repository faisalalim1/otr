// Dev runner: compiles TypeScript in watch mode and restarts the given entry on change.
// tsc is used (not tsx/esbuild) because NestJS needs emitDecoratorMetadata.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const entry = process.argv[2] ?? 'dist/main.js';
const tsc = spawn('pnpm', ['exec', 'tsc', '-p', 'tsconfig.build.json', '--watch', '--preserveWatchOutput'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

const envArgs = existsSync('../../.env') ? ['--env-file=../../.env'] : [];
let app;
const start = () => {
  if (!existsSync(entry)) return setTimeout(start, 500);
  app = spawn(process.execPath, [...envArgs, '--watch', entry], { stdio: 'inherit' });
};
setTimeout(start, 1500);

const stop = () => {
  tsc.kill();
  app?.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
