'use strict';

const express = require('express');
const policy = require('../policy');
const { requireUser } = require('../middleware');
const { createSetupToken } = require('../auth');
const { verifyChain } = require('../audit');
const { withTx } = require('../db');

const ROLES = [
  ['case_coordinator', 'Case Coordinator'],
  ['lawyer', 'Volunteer lawyer'],
  ['psychologist', 'Volunteer psychologist'],
  ['social_worker', 'Social worker'],
  ['interpreter', 'Interpreter'],
  ['mediator', 'Mediator'],
  ['senior_lawyer', 'Senior Staff Lawyer'],
  ['senior_psychologist', 'Senior Clinical Psychologist'],
  ['executive_director', 'Executive Director'],
  ['system_admin', 'System administrator'],
];
const ROLE_KEYS = ROLES.map(([k]) => k);

module.exports = function adminRoutes({ config, pool, audit }) {
  const r = express.Router();

  const onlyAdmin = (req, res, next) => {
    if (!req.user || !policy.canManageUsers(req.user)) {
      return res.status(404).render('error.njk', { title: 'Not found', message: 'This page does not exist, or you do not have access to it.' });
    }
    next();
  };

  r.get('/admin/users', requireUser, onlyAdmin, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, name, email, role, active, totp_enabled, locked_until, last_login_at,
                (SELECT count(*) FROM case_members m WHERE m.user_id = u.id AND m.removed_at IS NULL) AS cases
           FROM users u ORDER BY active DESC, name`
      );
      res.render('admin_users.njk', { title: 'People', people: rows, roles: ROLES });
    } catch (e) {
      next(e);
    }
  });

  r.post('/admin/users', requireUser, onlyAdmin, async (req, res, next) => {
    try {
      const name = String(req.body.name || '').trim().slice(0, 120);
      const email = String(req.body.email || '').trim().toLowerCase().slice(0, 254);
      const role = String(req.body.role || '');
      if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !ROLE_KEYS.includes(role)) {
        return res.status(400).render('error.njk', { title: 'Not added', message: 'Give a name, a valid email and a role.' });
      }
      const exists = await pool.query('SELECT 1 FROM users WHERE email = $1', [email]);
      if (exists.rows[0]) return res.status(400).render('error.njk', { title: 'Not added', message: 'Someone with that email already has an account.' });
      const { rows } = await pool.query('INSERT INTO users(name, email, role) VALUES ($1,$2,$3) RETURNING id', [name, email, role]);
      const token = await createSetupToken(pool, rows[0].id);
      await audit({ userId: req.user.id, action: 'user.create', target: `user:${rows[0].id}`, ip: req.ip, detail: { role } });
      res.render('setup_link.njk', { title: 'Setup link', person: { name, email }, link: `${config.baseUrl}/setup/${token}` });
    } catch (e) {
      next(e);
    }
  });

  r.post('/admin/users/:id/role', requireUser, onlyAdmin, async (req, res, next) => {
    try {
      const role = String(req.body.role || '');
      if (!ROLE_KEYS.includes(role)) return res.redirect('/admin/users');
      await pool.query('UPDATE users SET role = $2 WHERE id = $1', [req.params.id, role]);
      await audit({ userId: req.user.id, action: 'user.role_change', target: `user:${req.params.id}`, ip: req.ip, detail: { role } });
      res.redirect('/admin/users');
    } catch (e) {
      next(e);
    }
  });

  // New setup link: clears the password and authenticator, so the person sets both again.
  r.post('/admin/users/:id/reset', requireUser, onlyAdmin, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `UPDATE users SET password_hash = NULL, totp_secret_enc = NULL, totp_enabled = FALSE, totp_last_step = NULL,
           failed_attempts = 0, locked_until = NULL WHERE id = $1 AND active RETURNING id, name, email`,
        [req.params.id]
      );
      if (!rows[0]) return res.redirect('/admin/users');
      await pool.query("DELETE FROM sessions WHERE (sess->>'userId')::text = $1::text", [String(rows[0].id)]);
      const token = await createSetupToken(pool, rows[0].id);
      await audit({ userId: req.user.id, action: 'user.reset', target: `user:${rows[0].id}`, ip: req.ip });
      res.render('setup_link.njk', { title: 'Setup link', person: rows[0], link: `${config.baseUrl}/setup/${token}` });
    } catch (e) {
      next(e);
    }
  });

  r.post('/admin/users/:id/deactivate', requireUser, onlyAdmin, async (req, res, next) => {
    try {
      if (String(req.params.id) === String(req.user.id)) return res.redirect('/admin/users');
      const cases = await withTx(pool, async (db) => {
        const u = await db.query('UPDATE users SET active = FALSE WHERE id = $1 RETURNING id', [req.params.id]);
        if (!u.rows[0]) return null;
        const m = await db.query('UPDATE case_members SET removed_at = now() WHERE user_id = $1 AND removed_at IS NULL', [req.params.id]);
        await db.query('UPDATE access_grants SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [req.params.id]);
        await db.query("DELETE FROM sessions WHERE (sess->>'userId')::text = $1::text", [String(req.params.id)]);
        return m.rowCount;
      });
      if (cases !== null) await audit({ userId: req.user.id, action: 'user.deactivate', target: `user:${req.params.id}`, ip: req.ip, detail: { cases_removed: cases } });
      res.redirect('/admin/users');
    } catch (e) {
      next(e);
    }
  });

  r.post('/admin/users/:id/unlock', requireUser, onlyAdmin, async (req, res, next) => {
    try {
      await pool.query('UPDATE users SET locked_until = NULL, failed_attempts = 0 WHERE id = $1', [req.params.id]);
      await audit({ userId: req.user.id, action: 'user.unlock', target: `user:${req.params.id}`, ip: req.ip });
      res.redirect('/admin/users');
    } catch (e) {
      next(e);
    }
  });

  // ---------- Audit log ----------
  r.get('/admin/audit', requireUser, async (req, res, next) => {
    try {
      if (!policy.canViewAudit(req.user)) return res.status(404).render('error.njk', { title: 'Not found', message: 'This page does not exist, or you do not have access to it.' });
      const params = [];
      const where = [];
      const code = String(req.query.case || '').trim().toUpperCase();
      if (code) {
        params.push(code);
        where.push(`c.case_code = $${params.length}`);
      }
      if (req.query.action) {
        params.push(`${String(req.query.action).slice(0, 40)}%`);
        where.push(`a.action LIKE $${params.length}`);
      }
      const { rows } = await pool.query(
        `SELECT a.id, a.at, a.action, a.target, a.ip, a.detail, u.name AS person, c.case_code
           FROM audit_events a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN cases c ON c.id = a.case_id
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
          ORDER BY a.id DESC LIMIT 500`,
        params
      );
      const chain = await verifyChain(pool);
      await audit({ userId: req.user.id, action: 'audit.view', ip: req.ip, detail: { case: code || null } });
      res.render('audit.njk', { title: 'Audit log', events: rows, chain, q: { case: code, action: req.query.action || '' } });
    } catch (e) {
      next(e);
    }
  });

  return r;
};
