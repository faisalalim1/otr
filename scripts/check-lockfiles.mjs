// CI guard: fail if an npm or yarn lockfile is committed anywhere in the repo.
import { execSync } from 'node:child_process';

const files = execSync('git ls-files', { encoding: 'utf8' }).split('\n');
const bad = files.filter((f) => /(^|\/)(package-lock\.json|yarn\.lock|npm-shrinkwrap\.json)$/.test(f));
if (bad.length) {
  console.error(`Only pnpm-lock.yaml is allowed. Remove: ${bad.join(', ')}`);
  process.exit(1);
}
console.log('Lockfile check passed.');
