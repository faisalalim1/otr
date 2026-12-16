// Blocks `npm install` / `yarn install` at the repo root. pnpm is the only package manager.
const agent = process.env.npm_config_user_agent ?? '';
if (!agent.startsWith('pnpm/')) {
  console.error('\nThis repository uses pnpm only. Run `pnpm install` instead.\n');
  process.exit(1);
}
