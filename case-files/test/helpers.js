'use strict';

const crypto = require('node:crypto');
const request = require('supertest');
const { authenticator } = require('otplib');
const { loadConfig } = require('../src/config');
const { makePool, migrate } = require('../src/db');
const { createApp } = require('../src/server');
const { makeCipher } = require('../src/crypto');
const { hashPassword } = require('../src/auth');

const DB = process.env.TEST_DATABASE_URL || 'postgres://postgres@127.0.0.1:55432/cf_test';

function testEnv(extra = {}) {
  return {
    DATABASE_URL: DB,
    BASE_URL: 'http://localhost:3000',
    DATA_KEY_CURRENT: '1',
    DATA_KEY_1: crypto.randomBytes(32).toString('base64'),
    SESSION_SECRET: 'x'.repeat(40),
    GHL_WEBHOOK_SECRET: 'w'.repeat(40),
    GHL_SSO_KEY: 'test-shared-secret',
    GHL_LOCATION_ID: 'loc-client-services',
    SECURE_COOKIES: 'false',
    TRUST_PROXY: 'false',
    ...extra,
  };
}

async function setup(extraEnv) {
  const config = loadConfig(testEnv(extraEnv));
  const pool = makePool(config.databaseUrl);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const app = createApp({ config, pool });
  const cipher = makeCipher(config.dataKeys, config.currentKeyId);
  return { config, pool, app, cipher };
}

const PASSWORD = 'correct horse battery staple';

async function makeUser(t, { name, email, role }) {
  const secret = authenticator.generateSecret(20);
  const { rows } = await t.pool.query(
    `INSERT INTO users(name, email, role, password_hash, totp_enabled) VALUES ($1,$2,$3,$4,TRUE) RETURNING id`,
    [name, email, role, await hashPassword(PASSWORD)]
  );
  const id = rows[0].id;
  await t.pool.query('UPDATE users SET totp_secret_enc = $2 WHERE id = $1', [id, t.cipher.encryptText(secret, `totp:${id}`)]);
  return { id, name, email, role, secret };
}

function csrfFrom(html) {
  const m = /name="_csrf" value="([^"]+)"/.exec(html);
  if (!m) throw new Error('No CSRF token on page');
  return m[1];
}

// Signs a user in and returns a supertest agent holding the session.
async function login(t, user, { launch } = {}) {
  const agent = request.agent(t.app);
  const page = await agent.get(launch ? `/login?launch=${launch}` : '/login');
  const res = await agent.post('/login').type('form').send({
    _csrf: csrfFrom(page.text),
    email: user.email,
    password: PASSWORD,
    code: authenticator.generate(user.secret),
    launch: launch || '',
  });
  if (res.status !== 302 || res.headers.location !== '/cases') {
    throw new Error(`Login failed for ${user.email}: ${res.status}`);
  }
  return agent;
}

async function syncCase(t, body) {
  return request(t.app).post('/api/ghl/case-sync').set('X-Balance-Secret', t.config.ghl.webhookSecret).send(body);
}

module.exports = { setup, makeUser, login, csrfFrom, syncCase, PASSWORD };
