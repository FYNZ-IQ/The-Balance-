'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { safeEqual } = require('../crypto');
const { parseCaseSync } = require('../ghl');
const { withTx } = require('../db');

// Endpoints called by GoHighLevel workflows ("Custom Webhook" action).
// Each request must carry the shared secret in the X-Balance-Secret header.
module.exports = function ghlApi({ config, pool, cipher, audit }) {
  const r = express.Router();
  r.use(rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false }));

  r.use(async (req, res, next) => {
    const given = req.get('x-balance-secret') || '';
    if (!safeEqual(given, config.ghl.webhookSecret)) {
      await audit({ action: 'webhook.refused', ip: req.ip, detail: { path: req.path } }).catch(() => {});
      return res.status(401).json({ error: 'unauthorized' });
    }
    next();
  });

  // Creates or updates a case and its team from the GHL opportunity.
  r.post('/case-sync', async (req, res, next) => {
    try {
      const p = parseCaseSync(req.body);
      if (p.error) return res.status(400).json({ error: p.error });

      // Resolve team emails to active app users before changing anything.
      const resolved = {};
      const unknown = [];
      for (const [role, email] of Object.entries(p.team)) {
        if (!email) {
          resolved[role] = null;
          continue;
        }
        const { rows } = await pool.query(
          "SELECT id FROM users WHERE email = $1 AND active AND role NOT IN ('system_admin','executive_director')",
          [email]
        );
        if (rows[0]) resolved[role] = rows[0].id;
        else unknown.push(email);
      }
      if (unknown.length) {
        await audit({ action: 'webhook.case_sync_rejected', ip: req.ip, detail: { case_code: p.caseCode, unknown } });
        return res.status(422).json({ error: 'Some team members have no active Case Files account', unknown });
      }

      const changes = await withTx(pool, async (db) => {
        const existing = await db.query('SELECT id FROM cases WHERE case_code = $1 FOR UPDATE', [p.caseCode]);
        let caseId = existing.rows[0]?.id;
        const label = p.clientLabel ? cipher.encryptText(p.clientLabel, `client:${p.caseCode}`) : null;
        if (!caseId) {
          const ins = await db.query(
            `INSERT INTO cases(case_code, ghl_opportunity_id, ghl_contact_id, case_type, risk_level, status, client_label_enc)
             VALUES ($1,$2,$3,$4,$5,COALESCE($6,'open'),$7) RETURNING id`,
            [p.caseCode, p.opportunityId, p.contactId, p.caseType, p.riskLevel, p.status, label]
          );
          caseId = ins.rows[0].id;
        } else {
          await db.query(
            `UPDATE cases SET
               ghl_opportunity_id = COALESCE($2, ghl_opportunity_id),
               ghl_contact_id = COALESCE($3, ghl_contact_id),
               case_type = COALESCE($4, case_type),
               risk_level = COALESCE($5, risk_level),
               status = COALESCE($6, status),
               client_label_enc = COALESCE($7, client_label_enc),
               updated_at = now()
             WHERE id = $1`,
            [caseId, p.opportunityId, p.contactId, p.caseType, p.riskLevel, p.status, label]
          );
        }
        const added = [];
        const removed = [];
        for (const [role, userId] of Object.entries(resolved)) {
          const cur = await db.query(
            'SELECT id, user_id FROM case_members WHERE case_id = $1 AND role_on_case = $2 AND removed_at IS NULL',
            [caseId, role]
          );
          for (const m of cur.rows) {
            if (String(m.user_id) !== String(userId)) {
              await db.query('UPDATE case_members SET removed_at = now() WHERE id = $1', [m.id]);
              removed.push({ role, user: Number(m.user_id) });
            }
          }
          if (userId && !cur.rows.some((m) => String(m.user_id) === String(userId))) {
            await db.query('INSERT INTO case_members(case_id, user_id, role_on_case) VALUES ($1,$2,$3)', [caseId, userId, role]);
            added.push({ role, user: Number(userId) });
          }
        }
        return { caseId, created: !existing.rows[0], added, removed };
      });

      await audit({
        action: changes.created ? 'webhook.case_created' : 'webhook.case_updated',
        caseId: changes.caseId,
        ip: req.ip,
        detail: { case_code: p.caseCode, added: changes.added, removed: changes.removed, status: p.status, risk: p.riskLevel },
      });
      res.json({ ok: true, case_code: p.caseCode, case_url: `${config.baseUrl}/cases/${p.caseCode}`, added: changes.added.length, removed: changes.removed.length });
    } catch (e) {
      next(e);
    }
  });

  // Ends someone's access everywhere, for the GHL offboarding workflow.
  r.post('/user-deactivate', async (req, res, next) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      if (!email) return res.status(400).json({ error: 'email is required' });
      const out = await withTx(pool, async (db) => {
        const u = await db.query("UPDATE users SET active = FALSE WHERE email = $1 AND role <> 'system_admin' RETURNING id", [email]);
        if (!u.rows[0]) return null;
        const id = u.rows[0].id;
        const m = await db.query('UPDATE case_members SET removed_at = now() WHERE user_id = $1 AND removed_at IS NULL', [id]);
        await db.query('UPDATE access_grants SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
        await db.query("DELETE FROM sessions WHERE (sess->>'userId')::text = $1::text", [String(id)]);
        return { id, cases: m.rowCount };
      });
      if (!out) return res.status(404).json({ error: 'No such user' });
      await audit({ action: 'webhook.user_deactivated', target: `user:${out.id}`, ip: req.ip, detail: { cases_removed: out.cases } });
      res.json({ ok: true, cases_removed: out.cases });
    } catch (e) {
      next(e);
    }
  });

  // eslint-disable-next-line no-unused-vars
  r.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ error: 'server error' });
  });

  return r;
};
