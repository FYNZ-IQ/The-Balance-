'use strict';
// Prints fresh secrets for .env. Run once per installation and keep the output safe.
const crypto = require('node:crypto');
const b = (n) => crypto.randomBytes(n).toString('base64');
const u = (n) => crypto.randomBytes(n).toString('base64url');
console.log(`DATA_KEY_CURRENT=1
DATA_KEY_1=${b(32)}
SESSION_SECRET=${u(48)}
GHL_WEBHOOK_SECRET=${u(32)}
POSTGRES_PASSWORD=${u(24)}`);
