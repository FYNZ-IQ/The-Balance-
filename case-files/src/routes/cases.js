'use strict';

const express = require('express');
const multer = require('multer');
const policy = require('../policy');
const { requireUser } = require('../middleware');
const { CASE_CODE_RE, sendAlert } = require('../ghl');

const ALLOWED_MIME = new Set([
  'application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'audio/mpeg', 'audio/mp4', 'audio/ogg',
]);

async function loadCaseCtx(pool, user, caseCode) {
  const code = String(caseCode || '').toUpperCase();
  if (!CASE_CODE_RE.test(code)) return null;
  const { rows } = await pool.query('SELECT * FROM cases WHERE case_code = $1', [code]);
  const c = rows[0];
  if (!c) return null;
  const memberships = (await pool.query(
    'SELECT role_on_case FROM case_members WHERE case_id = $1 AND user_id = $2 AND removed_at IS NULL',
    [c.id, user.id]
  )).rows;
  const grants = (await pool.query(
    `SELECT id, categories, kind, expires_at FROM access_grants
      WHERE case_id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()`,
    [c.id, user.id]
  )).rows;
  return { case: c, ctx: { user, memberships, grants } };
}

module.exports = function caseRoutes({ config, pool, cipher, audit }) {
  const r = express.Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } });

  const notFound = (res) => res.status(404).render('error.njk', { title: 'Not found', message: 'This page does not exist, or you do not have access to it.' });

  // ---------- Case list ----------
  r.get('/cases', requireUser, async (req, res, next) => {
    try {
      const u = req.user;
      if (u.role === 'system_admin') return res.redirect('/admin/users');
      const q = String(req.query.q || '').trim().toUpperCase().slice(0, 40);
      const params = [];
      let where = 'TRUE';
      if (!policy.seesAllCases(u)) {
        params.push(u.id);
        where = `(c.id IN (SELECT case_id FROM case_members WHERE user_id = $1 AND removed_at IS NULL)
                  OR c.id IN (SELECT case_id FROM access_grants WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()))`;
      }
      if (q) {
        params.push(`%${q}%`);
        where += ` AND c.case_code LIKE $${params.length}`;
      }
      const { rows } = await pool.query(
        `SELECT c.case_code, c.case_type, c.risk_level, c.status, c.updated_at,
                (SELECT string_agg(u.name || ' (' || replace(m.role_on_case, '_', ' ') || ')', ', ' ORDER BY m.role_on_case)
                   FROM case_members m JOIN users u ON u.id = m.user_id
                  WHERE m.case_id = c.id AND m.removed_at IS NULL) AS team
           FROM cases c WHERE ${where} ORDER BY c.updated_at DESC LIMIT 200`,
        params
      );
      res.render('cases.njk', { title: 'Cases', cases: rows, q });
    } catch (e) {
      next(e);
    }
  });

  // ---------- One case ----------
  r.get('/cases/:code', requireUser, async (req, res, next) => {
    try {
      const loaded = await loadCaseCtx(pool, req.user, req.params.code);
      if (!loaded || !policy.canOpenCase(loaded.ctx)) return notFound(res);
      const { case: c, ctx } = loaded;
      const readable = [...policy.readableCategories(ctx)];
      const aadNote = (id) => `note:${c.id}:${id}`;

      const notes = readable.length
        ? (await pool.query(
            `SELECT n.id, n.category, n.body_enc, n.created_at, n.corrects_id, u.name AS author
               FROM notes n JOIN users u ON u.id = n.author_id
              WHERE n.case_id = $1 AND n.category = ANY($2) ORDER BY n.created_at DESC`,
            [c.id, readable]
          )).rows.map((n) => ({ ...n, body: cipher.decryptText(n.body_enc, aadNote(n.id)) }))
        : [];
      const docs = readable.length
        ? (await pool.query(
            `SELECT d.id, d.category, d.filename_enc, d.mime_type, d.size_bytes, d.created_at, u.name AS uploader
               FROM documents d JOIN users u ON u.id = d.uploader_id
              WHERE d.case_id = $1 AND d.category = ANY($2) ORDER BY d.created_at DESC`,
            [c.id, readable]
          )).rows.map((d) => ({ ...d, filename: cipher.decryptText(d.filename_enc, `docname:${c.id}:${d.id}`) }))
        : [];
      const team = (await pool.query(
        `SELECT u.name, m.role_on_case FROM case_members m JOIN users u ON u.id = m.user_id
          WHERE m.case_id = $1 AND m.removed_at IS NULL ORDER BY m.role_on_case`,
        [c.id]
      )).rows;
      const grants = (await pool.query(
        `SELECT g.id, g.categories, g.kind, g.reason, g.expires_at, u.name AS person, gb.name AS granted_by
           FROM access_grants g JOIN users u ON u.id = g.user_id JOIN users gb ON gb.id = g.granted_by
          WHERE g.case_id = $1 AND g.revoked_at IS NULL AND g.expires_at > now() ORDER BY g.created_at DESC`,
        [c.id]
      )).rows;
      const writable = policy.CATEGORIES.filter((cat) => policy.canWrite(ctx, cat));
      const grantable = policy.grantableCategories(req.user);
      const grantees = grantable.length
        ? (await pool.query(
            `SELECT id, name, role FROM users WHERE active AND role IN ('case_coordinator','lawyer','psychologist','social_worker') AND id <> $1 ORDER BY name`,
            [req.user.id]
          )).rows
        : [];

      await audit({ userId: req.user.id, action: 'case.view', caseId: c.id, ip: req.ip, detail: { categories: readable } });
      res.render('case.njk', {
        title: c.case_code,
        c,
        clientLabel: c.client_label_enc ? cipher.decryptText(c.client_label_enc, `client:${c.case_code}`) : null,
        readable,
        writable,
        notes,
        docs,
        team,
        grants,
        grantable,
        grantees,
        canEmergency: policy.canUseEmergencyAccess(req.user) && readable.length === 0,
        maxUploadMb: config.maxUploadMb,
        emergencyHours: config.emergencyAccessHours,
        hiddenCategories: policy.CATEGORIES.filter((x) => !readable.includes(x)),
      });
    } catch (e) {
      next(e);
    }
  });

  // ---------- Add a note (notes are never edited; a correction is a new note) ----------
  r.post('/cases/:code/notes', requireUser, async (req, res, next) => {
    try {
      const loaded = await loadCaseCtx(pool, req.user, req.params.code);
      if (!loaded || !policy.canOpenCase(loaded.ctx)) return notFound(res);
      const { case: c, ctx } = loaded;
      const category = String(req.body.category || '');
      const body = String(req.body.body || '').trim();
      if (!policy.CATEGORIES.includes(category) || !policy.canWrite(ctx, category)) return notFound(res);
      if (!body || body.length > 50000) {
        return res.status(400).render('error.njk', { title: 'Note not saved', message: 'A note needs some text, up to 50,000 characters.' });
      }
      let correctsId = null;
      if (req.body.corrects_id) {
        const { rows } = await pool.query('SELECT id FROM notes WHERE id = $1 AND case_id = $2 AND category = $3', [req.body.corrects_id, c.id, category]);
        correctsId = rows[0]?.id || null;
      }
      // Reserve the id first so the ciphertext can be bound to it.
      const { rows: idRows } = await pool.query("SELECT nextval('notes_id_seq') AS id");
      const id = idRows[0].id;
      await pool.query(
        'INSERT INTO notes(id, case_id, author_id, category, body_enc, corrects_id) VALUES ($1,$2,$3,$4,$5,$6)',
        [id, c.id, req.user.id, category, cipher.encryptText(body, `note:${c.id}:${id}`), correctsId]
      );
      await pool.query('UPDATE cases SET updated_at = now() WHERE id = $1', [c.id]);
      await audit({ userId: req.user.id, action: 'note.add', caseId: c.id, target: `note:${id}`, ip: req.ip, detail: { category, corrects: correctsId } });
      res.redirect(`/cases/${c.case_code}#notes`);
    } catch (e) {
      next(e);
    }
  });

  // ---------- Documents ----------
  r.post('/cases/:code/documents', requireUser, upload.single('file'), async (req, res, next) => {
    try {
      if (!req.checkCsrf()) return res.status(403).render('error.njk', { title: 'Form expired', message: 'This form has expired. Go back, reload the page and try again.' });
      const loaded = await loadCaseCtx(pool, req.user, req.params.code);
      if (!loaded || !policy.canOpenCase(loaded.ctx)) return notFound(res);
      const { case: c, ctx } = loaded;
      const category = String(req.body.category || '');
      if (!policy.CATEGORIES.includes(category) || !policy.canWrite(ctx, category)) return notFound(res);
      const f = req.file;
      if (!f || !f.size) return res.status(400).render('error.njk', { title: 'No file', message: 'Choose a file to upload.' });
      if (!ALLOWED_MIME.has(f.mimetype)) {
        return res.status(400).render('error.njk', { title: 'File type not allowed', message: 'Upload PDF, Word, image, plain text or audio files.' });
      }
      const name = String(f.originalname || 'file').replace(/[\r\n"\\/]/g, '_').slice(0, 200);
      const { rows: idRows } = await pool.query("SELECT nextval('documents_id_seq') AS id");
      const id = idRows[0].id;
      await pool.query(
        `INSERT INTO documents(id, case_id, uploader_id, category, filename_enc, mime_type, size_bytes, content_enc)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, c.id, req.user.id, category, cipher.encryptText(name, `docname:${c.id}:${id}`), f.mimetype, f.size, cipher.encryptBytes(f.buffer, `doc:${c.id}:${id}`)]
      );
      await pool.query('UPDATE cases SET updated_at = now() WHERE id = $1', [c.id]);
      await audit({ userId: req.user.id, action: 'document.upload', caseId: c.id, target: `document:${id}`, ip: req.ip, detail: { category, size: f.size, mime: f.mimetype } });
      res.redirect(`/cases/${c.case_code}#documents`);
    } catch (e) {
      next(e);
    }
  });

  r.get('/cases/:code/documents/:id', requireUser, async (req, res, next) => {
    try {
      const loaded = await loadCaseCtx(pool, req.user, req.params.code);
      if (!loaded || !policy.canOpenCase(loaded.ctx)) return notFound(res);
      const { case: c, ctx } = loaded;
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id)) return notFound(res);
      const { rows } = await pool.query('SELECT * FROM documents WHERE id = $1 AND case_id = $2', [id, c.id]);
      const d = rows[0];
      if (!d || !policy.canRead(ctx, d.category)) return notFound(res);
      const content = cipher.decryptBytes(d.content_enc, `doc:${c.id}:${d.id}`);
      const name = cipher.decryptText(d.filename_enc, `docname:${c.id}:${d.id}`);
      await audit({ userId: req.user.id, action: 'document.download', caseId: c.id, target: `document:${d.id}`, ip: req.ip });
      res.set({
        'Content-Type': d.mime_type,
        'Content-Disposition': `attachment; filename="${name.replace(/[^\w.\- ]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      });
      res.send(content);
    } catch (e) {
      next(e);
    }
  });

  // ---------- A senior lets someone read their discipline's notes on this case ----------
  r.post('/cases/:code/grants', requireUser, async (req, res, next) => {
    try {
      const loaded = await loadCaseCtx(pool, req.user, req.params.code);
      if (!loaded || !policy.canOpenCase(loaded.ctx)) return notFound(res);
      const { case: c } = loaded;
      const allowed = policy.grantableCategories(req.user);
      const cat = String(req.body.category || '');
      const reason = String(req.body.reason || '').trim().slice(0, 500);
      const days = Math.min(Math.max(Number(req.body.days) || 7, 1), 90);
      if (!allowed.includes(cat) || !reason) {
        return res.status(400).render('error.njk', { title: 'Access not granted', message: 'Choose a person and give a reason.' });
      }
      const { rows } = await pool.query("SELECT id FROM users WHERE id = $1 AND active AND role <> 'system_admin'", [req.body.user_id]);
      if (!rows[0]) return res.status(400).render('error.njk', { title: 'Access not granted', message: 'That person was not found.' });
      const g = await pool.query(
        `INSERT INTO access_grants(case_id, user_id, categories, kind, reason, granted_by, expires_at)
         VALUES ($1,$2,$3,'senior_grant',$4,$5, now() + ($6 || ' days')::interval) RETURNING id`,
        [c.id, rows[0].id, [cat], reason, req.user.id, String(days)]
      );
      await audit({ userId: req.user.id, action: 'grant.create', caseId: c.id, target: `user:${rows[0].id}`, ip: req.ip, detail: { grant: g.rows[0].id, category: cat, days, reason } });
      res.redirect(`/cases/${c.case_code}#access`);
    } catch (e) {
      next(e);
    }
  });

  r.post('/cases/:code/grants/:id/revoke', requireUser, async (req, res, next) => {
    try {
      const loaded = await loadCaseCtx(pool, req.user, req.params.code);
      if (!loaded || !policy.canOpenCase(loaded.ctx)) return notFound(res);
      const { case: c } = loaded;
      const out = await pool.query(
        `UPDATE access_grants SET revoked_at = now()
          WHERE id = $1 AND case_id = $2 AND revoked_at IS NULL AND (granted_by = $3 OR user_id = $3) RETURNING id`,
        [req.params.id, c.id, req.user.id]
      );
      if (!out.rows[0]) return notFound(res);
      await audit({ userId: req.user.id, action: 'grant.revoke', caseId: c.id, target: `grant:${req.params.id}`, ip: req.ip });
      res.redirect(`/cases/${c.case_code}#access`);
    } catch (e) {
      next(e);
    }
  });

  // ---------- Executive Director emergency access ----------
  r.post('/cases/:code/emergency', requireUser, async (req, res, next) => {
    try {
      if (!policy.canUseEmergencyAccess(req.user)) return notFound(res);
      const loaded = await loadCaseCtx(pool, req.user, req.params.code);
      if (!loaded) return notFound(res);
      const { case: c } = loaded;
      const reason = String(req.body.reason || '').trim().slice(0, 1000);
      if (reason.length < 20) {
        return res.status(400).render('error.njk', { title: 'Reason needed', message: 'Write at least a sentence explaining why emergency access is needed. The Ethics Committee will read it.' });
      }
      const g = await pool.query(
        `INSERT INTO access_grants(case_id, user_id, categories, kind, reason, granted_by, expires_at)
         VALUES ($1,$2,$3,'emergency',$4,$2, now() + ($5 || ' hours')::interval) RETURNING id`,
        [c.id, req.user.id, policy.CATEGORIES, reason, String(config.emergencyAccessHours)]
      );
      await audit({ userId: req.user.id, action: 'emergency.access', caseId: c.id, ip: req.ip, detail: { grant: g.rows[0].id, reason } });
      await sendAlert(config.alertWebhookUrl, {
        event: 'emergency_access',
        case_code: c.case_code,
        by: req.user.name,
        at: new Date().toISOString(),
        hours: config.emergencyAccessHours,
      });
      res.redirect(`/cases/${c.case_code}`);
    } catch (e) {
      next(e);
    }
  });

  return r;
};

module.exports.loadCaseCtx = loadCaseCtx;
