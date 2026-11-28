'use strict';

const crypto = require('node:crypto');

// GoHighLevel custom pages receive the signed-in user's details as a string encrypted
// with the Marketplace app's Shared Secret. GHL uses CryptoJS AES with a passphrase, which
// is the OpenSSL "Salted__" format: base64("Salted__" + 8-byte salt + AES-256-CBC data),
// with key and IV derived by EVP_BytesToKey using MD5.
function evpBytesToKey(password, salt, keyLen = 32, ivLen = 16) {
  const pass = Buffer.from(password, 'utf8');
  let out = Buffer.alloc(0);
  let prev = Buffer.alloc(0);
  while (out.length < keyLen + ivLen) {
    prev = crypto.createHash('md5').update(Buffer.concat([prev, pass, salt])).digest();
    out = Buffer.concat([out, prev]);
  }
  return { key: out.subarray(0, keyLen), iv: out.subarray(keyLen, keyLen + ivLen) };
}

function decryptSsoPayload(encrypted, sharedSecret) {
  if (!sharedSecret) throw new Error('GHL sign-on is not configured');
  const raw = Buffer.from(String(encrypted || ''), 'base64');
  if (raw.length < 32 || raw.subarray(0, 8).toString('latin1') !== 'Salted__') {
    throw new Error('Unexpected payload format');
  }
  const salt = raw.subarray(8, 16);
  const { key, iv } = evpBytesToKey(sharedSecret, salt);
  const d = crypto.createDecipheriv('aes-256-cbc', key, iv);
  const plain = Buffer.concat([d.update(raw.subarray(16)), d.final()]).toString('utf8');
  return JSON.parse(plain);
}

// For tests and local development: produces the same format GHL sends.
function encryptSsoPayload(obj, sharedSecret) {
  const salt = crypto.randomBytes(8);
  const { key, iv } = evpBytesToKey(sharedSecret, salt);
  const c = crypto.createCipheriv('aes-256-cbc', key, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([Buffer.from('Salted__', 'latin1'), salt, ct]).toString('base64');
}

const CASE_CODE_RE = /^[A-Z0-9][A-Z0-9-]{2,39}$/;
const TEAM_FIELDS = {
  lawyer: 'lawyer_email',
  psychologist: 'psychologist_email',
  social_worker: 'social_worker_email',
  interpreter: 'interpreter_email',
  mediator: 'mediator_email',
};

function cleanStr(v, max = 120) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

// Reads the body of the GHL workflow webhook. GHL custom webhooks can send any JSON we
// define, so the workflow is set up to send exactly these keys (see docs/GHL-SETUP.md).
function parseCaseSync(body) {
  const b = body && typeof body === 'object' ? body : {};
  const caseCode = cleanStr(b.case_code, 40)?.toUpperCase();
  if (!caseCode || !CASE_CODE_RE.test(caseCode)) {
    return { error: 'case_code is missing or not in the expected format (e.g. TB-2026-0142)' };
  }
  const team = {};
  for (const [role, key] of Object.entries(TEAM_FIELDS)) {
    if (!(key in b)) continue; // key absent: leave that role as it is
    const email = cleanStr(b[key], 254)?.toLowerCase() || null;
    team[role] = email; // empty: remove whoever holds the role
  }
  return {
    caseCode,
    opportunityId: cleanStr(b.opportunity_id, 64),
    contactId: cleanStr(b.contact_id, 64),
    caseType: cleanStr(b.case_type, 60),
    riskLevel: cleanStr(b.risk_level, 30),
    status: cleanStr(b.status, 30),
    clientLabel: cleanStr(b.client_label, 120),
    team,
  };
}

async function sendAlert(url, payload) {
  if (!url) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
  } catch (e) {
    console.error('Alert webhook failed:', e.message);
  }
}

module.exports = { decryptSsoPayload, encryptSsoPayload, parseCaseSync, sendAlert, CASE_CODE_RE, TEAM_FIELDS };
