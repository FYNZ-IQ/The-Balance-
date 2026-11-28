'use strict';
const { makePool } = require('../src/db');
const { verifyChain } = require('../src/audit');

(async () => {
  const pool = makePool(process.env.DATABASE_URL);
  const r = await verifyChain(pool);
  await pool.end();
  if (r.ok) console.log(`Audit log OK: ${r.count} entries, chain intact.`);
  else { console.error(`Audit log BROKEN at entry ${r.brokenAt} of ${r.count}.`); process.exit(2); }
})().catch((e) => { console.error(e.message); process.exit(1); });
