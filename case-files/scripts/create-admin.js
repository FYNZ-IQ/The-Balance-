'use strict';
// Creates the first system administrator and prints their one-time setup link.
// Usage: npm run create-admin -- "Full Name" email@example.org
const { loadConfig } = require('../src/config');
const { makePool, migrate } = require('../src/db');
const { createSetupToken } = require('../src/auth');
const { audit } = require('../src/audit');

(async () => {
  const [name, email] = process.argv.slice(2);
  if (!name || !email) {
    console.error('Usage: npm run create-admin -- "Full Name" email@example.org');
    process.exit(1);
  }
  const config = loadConfig();
  const pool = makePool(config.databaseUrl);
  await migrate(pool);
  const { rows } = await pool.query(
    `INSERT INTO users(name, email, role) VALUES ($1, lower($2), 'system_admin')
     ON CONFLICT (email) DO UPDATE SET role = 'system_admin', active = TRUE RETURNING id`,
    [name, email]
  );
  const token = await createSetupToken(pool, rows[0].id);
  await audit(pool, { action: 'user.create_admin_cli', target: `user:${rows[0].id}` });
  await pool.end();
  console.log(`Setup link (works once, expires in 48 hours):\n${config.baseUrl}/setup/${token}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
