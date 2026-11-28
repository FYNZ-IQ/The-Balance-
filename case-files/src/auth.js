'use strict';

const argon2 = require('argon2');
const { authenticator } = require('otplib');
const { sha256, randomToken } = require('./crypto');

authenticator.options = { step: 30, window: 1, digits: 6 };

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const SETUP_TOKEN_HOURS = 48;

// A short list of passwords that pass a length rule but are still guessed first.
const COMMON = new Set([
  'password1234', 'password12345', 'password123456', '123456789012', '1234567890123',
  'qwertyuiop12', 'qwerty123456', 'iloveyou1234', 'welcome12345', 'adminadmin12',
  'thebalance123', 'thebalance2026', 'balance12345', 'ethiopia1234', 'addisababa123',
  'abcdefghijkl', 'letmein12345', 'changeme1234', 'passwordpassword',
]);

function checkPasswordPolicy(password, { email = '', name = '' } = {}) {
  const errors = [];
  const p = String(password || '');
  if (p.length < 12) errors.push('Use at least 12 characters.');
  if (p.length > 200) errors.push('Use at most 200 characters.');
  const lower = p.toLowerCase();
  if (COMMON.has(lower)) errors.push('That password is too common. Choose another.');
  if (/^(.)\1+$/.test(p)) errors.push('Do not repeat one character.');
  const local = String(email).split('@')[0].toLowerCase();
  if (local.length >= 4 && lower.includes(local)) errors.push('Do not include your email name in the password.');
  for (const part of String(name).toLowerCase().split(/\s+/)) {
    if (part.length >= 4 && lower.includes(part)) {
      errors.push('Do not include your name in the password.');
      break;
    }
  }
  return errors;
}

function hashPassword(password) {
  return argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

async function verifyPassword(hash, password) {
  if (!hash) return false;
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

// Used when the email is unknown, so a wrong email takes as long as a wrong password.
const DUMMY_HASH_P = hashPassword('dummy-password-for-timing');

function newTotpSecret() {
  return authenticator.generateSecret(20);
}

function totpUri(email, secret) {
  return authenticator.keyuri(email, 'The Balance Case Files', secret);
}

// Returns the time step the code matched, or null. Refuses a step at or before lastStep,
// so the same code cannot be used twice.
function checkTotp(secret, code, lastStep) {
  const token = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(token)) return null;
  const delta = authenticator.checkDelta(token, secret);
  if (delta === null) return null;
  const step = Math.floor(Date.now() / 1000 / 30) + delta;
  if (lastStep !== null && lastStep !== undefined && step <= Number(lastStep)) return null;
  return step;
}

async function createSetupToken(pool, userId) {
  const token = randomToken();
  await pool.query('UPDATE setup_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [userId]);
  await pool.query(
    `INSERT INTO setup_tokens(token_hash, user_id, expires_at) VALUES ($1, $2, now() + ($3 || ' hours')::interval)`,
    [sha256(token), userId, String(SETUP_TOKEN_HOURS)]
  );
  return token;
}

async function findSetupToken(pool, token) {
  const { rows } = await pool.query(
    `SELECT t.token_hash, u.* FROM setup_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > now() AND u.active`,
    [sha256(String(token || ''))]
  );
  return rows[0] || null;
}

module.exports = {
  MAX_FAILED,
  LOCK_MINUTES,
  SETUP_TOKEN_HOURS,
  checkPasswordPolicy,
  hashPassword,
  verifyPassword,
  DUMMY_HASH_P,
  newTotpSecret,
  totpUri,
  checkTotp,
  createSetupToken,
  findSetupToken,
};
