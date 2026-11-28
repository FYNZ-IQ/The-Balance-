'use strict';
const { makePool, migrate } = require('../src/db');

(async () => {
  const pool = makePool(process.env.DATABASE_URL);
  await migrate(pool);
  await pool.end();
  console.log('Database is up to date.');
})().catch((e) => { console.error(e.message); process.exit(1); });
