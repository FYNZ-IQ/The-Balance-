'use strict';

const { loadConfig } = require('./config');
const { makePool, migrate } = require('./db');
const { createApp } = require('./server');

async function main() {
  const config = loadConfig();
  const pool = makePool(config.databaseUrl);
  await migrate(pool);
  const app = createApp({ config, pool });
  const server = app.listen(config.port, () => console.log(`Case Files listening on port ${config.port}`));
  const stop = () => server.close(() => pool.end().then(() => process.exit(0)));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
