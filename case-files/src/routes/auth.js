'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');
const auth = require('../auth');
const { decryptSsoPayload } = require('../ghl');
const { randomToken, sha256 } = require('../crypto');

module.exports = function authRoutes({ config, pool, cipher, audit }) {
  const r = express.Router();

  const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

  // ---------- Sign in: email + password + authenticator code, all on one form ----------

  async function launchFor(token) {
    if (!token) return null;
    const { rows } = await pool.query(
      'SELECT * FROM launch_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()',
      [sha256(String(token))]
    );
    return rows[0] || null;
  }

  r.get('/login', async (req, res, next) => {
    try {
      if (req.user) return res.redirect('/cases');
      const launch = await launchFor(req.query.launch);
      if (config.ghl.requireLaunch && !launch) {
        return res.render('login.njk', { title: 'Sign in', mustLaunch: true });
      }
      res.render('login.njk', { title: 'Sign in', email: launch?.email || '', launch: launch ? req.query.launch : '' });
    } catch (e) {
      next(e);
    }
  });

  r.post('/login', loginLimiter, async (req, res, next) => {
    const fail = (msg = 'The email, password or code is not right, or the account is locked.') =>
      res.status(401).render('login.njk', { title: 'Sign in', error: msg, email: req.body.email || '', launch: req.body.launch || '' });
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const password = String(req.body.password || '');
      const code = String(req.body.code || '');
      const ip = req.ip;

      let launch = null;
      if (config.ghl.requireLaunch || req.body.launch) {
        launch = await launchFor(req.body.launch);
        if (config.ghl.requireLaunch && (!launch || launch.email !== email)) {
          await audit({ action: 'login.refused_no_launch', ip, detail: { email } });
          return fail('Open Case Files from the menu in GoHighLevel, then sign in.');
        }
      }

      const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
      const user = rows[0];
      if (!user || !user.active || !user.password_hash || !user.totp_enabled) {
        await auth.verifyPassword(await auth.DUMMY_HASH_P, password);
        await audit({ action: 'login.failed', ip, detail: { email, reason: 'unknown_or_inactive' } });
        return fail();
      }
      if (user.locked_until && new Date(user.locked_until) > new Date()) {
        await audit({ userId: user.id, action: 'login.locked', ip });
        return fail();
      }

      const passOk = await auth.verifyPassword(user.password_hash, password);
      const step = passOk ? auth.checkTotp(cipher.decryptText(user.totp_secret_enc, `totp:${user.id}`), code, user.totp_last_step) : null;
      if (!passOk || step === null) {
        const attempts = user.failed_attempts + 1;
        const lock = attempts >= auth.MAX_FAILED;
        await pool.query(
          `UPDATE users SET failed_attempts = $2,
             locked_until = CASE WHEN $3 THEN now() + ($4 || ' minutes')::interval ELSE locked_until END
           WHERE id = $1`,
          [user.id, lock ? 0 : attempts, lock, String(auth.LOCK_MINUTES)]
        );
        await audit({ userId: user.id, action: lock ? 'login.lockout' : 'login.failed', ip, detail: { reason: passOk ? 'code' : 'password' } });
        return fail();
      }

      await pool.query(
        'UPDATE users SET failed_attempts = 0, locked_until = NULL, totp_last_step = $2, last_login_at = now() WHERE id = $1',
        [user.id, step]
      );
      if (launch) await pool.query('UPDATE launch_tokens SET used_at = now() WHERE token_hash = $1', [launch.token_hash]);

      await new Promise((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())));
      req.session.userId = user.id;
      req.session.loginAt = Date.now();
      req.session.csrf = randomToken(24);
      await audit({ userId: user.id, action: 'login.success', ip, detail: { via_ghl: !!launch } });
      res.redirect('/cases');
    } catch (e) {
      next(e);
    }
  });

  r.post('/logout', async (req, res) => {
    if (req.user) await audit({ userId: req.user.id, action: 'logout', ip: req.ip });
    req.session.destroy(() => res.redirect('/login'));
  });

  // ---------- First-time setup: set a password and enrol the authenticator ----------

  r.get('/setup/:token', async (req, res, next) => {
    try {
      const row = await auth.findSetupToken(pool, req.params.token);
      if (!row) return res.status(410).render('error.njk', { title: 'Link expired', message: 'This setup link has expired or was already used. Ask the system administrator for a new one.' });
      // Keep one pending secret per setup visit, so reloading shows the same QR code.
      if (!req.session.setup || req.session.setup.tokenHash !== row.token_hash) {
        req.session.setup = { tokenHash: row.token_hash, secret: auth.newTotpSecret() };
      }
      const uri = auth.totpUri(row.email, req.session.setup.secret);
      const qr = await QRCode.toDataURL(uri, { margin: 1, width: 220 });
      res.render('setup.njk', { title: 'Set up your account', person: row, qr, secret: req.session.setup.secret, token: req.params.token });
    } catch (e) {
      next(e);
    }
  });

  r.post('/setup/:token', loginLimiter, async (req, res, next) => {
    try {
      const row = await auth.findSetupToken(pool, req.params.token);
      if (!row || !req.session.setup || req.session.setup.tokenHash !== row.token_hash) {
        return res.status(410).render('error.njk', { title: 'Link expired', message: 'This setup link has expired or was already used. Ask the system administrator for a new one.' });
      }
      const { secret } = req.session.setup;
      const errors = auth.checkPasswordPolicy(req.body.password, { email: row.email, name: row.name });
      if (req.body.password !== req.body.password2) errors.push('The two passwords do not match.');
      const step = auth.checkTotp(secret, req.body.code, null);
      if (step === null) errors.push('The 6-digit code did not match. Check the time on your phone and try again.');
      if (errors.length) {
        const qr = await QRCode.toDataURL(auth.totpUri(row.email, secret), { margin: 1, width: 220 });
        return res.status(400).render('setup.njk', { title: 'Set up your account', person: row, qr, secret, token: req.params.token, errors });
      }
      const hash = await auth.hashPassword(req.body.password);
      await pool.query(
        `UPDATE users SET password_hash = $2, totp_secret_enc = $3, totp_enabled = TRUE, totp_last_step = $4,
           failed_attempts = 0, locked_until = NULL WHERE id = $1`,
        [row.id, hash, cipher.encryptText(secret, `totp:${row.id}`), step]
      );
      await pool.query('UPDATE setup_tokens SET used_at = now() WHERE token_hash = $1', [row.token_hash]);
      delete req.session.setup;
      await audit({ userId: row.id, action: 'account.setup_completed', ip: req.ip });
      res.render('message.njk', { title: 'Account ready', message: 'Your password and authenticator are set. You can now sign in.', link: { href: '/login', text: 'Go to sign in' } });
    } catch (e) {
      next(e);
    }
  });

  // ---------- Opening from the GoHighLevel menu ----------

  // Shown inside GHL. The script asks GHL for the signed-in user, then posts it here.
  r.get('/ghl/launch', (req, res) => {
    res.render('launch.njk', { title: 'Case Files', enabled: !!config.ghl.ssoKey });
  });

  r.post('/ghl/launch', express.json({ limit: '16kb' }), async (req, res) => {
    // JSON request from launch.js inside the GHL frame; it carries no session cookie,
    // so it is checked by decrypting the payload with the app's Shared Secret instead.
    try {
      const data = decryptSsoPayload(req.body?.payload, config.ghl.ssoKey);
      const email = String(data.email || '').trim().toLowerCase();
      const location = data.activeLocation || data.locationId || '';
      if (config.ghl.locationId && location !== config.ghl.locationId) {
        await audit({ action: 'ghl.launch_refused', ip: req.ip, detail: { reason: 'wrong_location', email } });
        return res.status(403).json({ error: 'Case Files can only be opened from the Client Services account.' });
      }
      const { rows } = await pool.query('SELECT id, active, ghl_user_id FROM users WHERE email = $1', [email]);
      const user = rows[0];
      if (!user || !user.active) {
        await audit({ action: 'ghl.launch_refused', ip: req.ip, detail: { reason: 'no_account', email } });
        return res.status(403).json({ error: 'You do not have a Case Files account. Ask the system administrator.' });
      }
      if (data.userId && !user.ghl_user_id) {
        await pool.query('UPDATE users SET ghl_user_id = $2 WHERE id = $1 AND ghl_user_id IS NULL', [user.id, String(data.userId)]);
      } else if (data.userId && user.ghl_user_id !== String(data.userId)) {
        await audit({ userId: user.id, action: 'ghl.launch_refused', ip: req.ip, detail: { reason: 'ghl_user_mismatch' } });
        return res.status(403).json({ error: 'This GoHighLevel user does not match the Case Files account.' });
      }
      const token = randomToken();
      await pool.query(
        `INSERT INTO launch_tokens(token_hash, email, ghl_user_id, expires_at) VALUES ($1,$2,$3, now() + interval '5 minutes')`,
        [sha256(token), email, data.userId ? String(data.userId) : null]
      );
      await audit({ userId: user.id, action: 'ghl.launch', ip: req.ip });
      res.json({ url: `${config.baseUrl}/login?launch=${encodeURIComponent(token)}` });
    } catch (e) {
      await audit({ action: 'ghl.launch_refused', ip: req.ip, detail: { reason: 'bad_payload' } }).catch(() => {});
      res.status(400).json({ error: 'Could not confirm who you are in GoHighLevel.' });
    }
  });

  return r;
};
