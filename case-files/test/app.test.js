'use strict';

const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { authenticator } = require('otplib');
const { setup, makeUser, login, csrfFrom, syncCase, PASSWORD } = require('./helpers');
const { encryptSsoPayload } = require('../src/ghl');
const { verifyChain } = require('../src/audit');

let t;
let people;

test.before(async () => {
  t = await setup();
  people = {
    lawyer: await makeUser(t, { name: 'Lawyer One', email: 'lawyer@x.org', role: 'lawyer' }),
    lawyer2: await makeUser(t, { name: 'Lawyer Two', email: 'lawyer2@x.org', role: 'lawyer' }),
    psych: await makeUser(t, { name: 'Psych One', email: 'psych@x.org', role: 'psychologist' }),
    coord: await makeUser(t, { name: 'Coord', email: 'coord@x.org', role: 'case_coordinator' }),
    seniorPsych: await makeUser(t, { name: 'Senior Psych', email: 'spsych@x.org', role: 'senior_psychologist' }),
    ed: await makeUser(t, { name: 'Director', email: 'ed@x.org', role: 'executive_director' }),
    admin: await makeUser(t, { name: 'Admin', email: 'admin@x.org', role: 'system_admin' }),
  };
});

test.after(async () => {
  await t.pool.end();
});

test('webhook refuses requests without the secret', async () => {
  const res = await request(t.app).post('/api/ghl/case-sync').send({ case_code: 'TB-2026-0001' });
  assert.strictEqual(res.status, 401);
});

test('webhook rejects team members without an account', async () => {
  const res = await syncCase(t, { case_code: 'TB-2026-0009', lawyer_email: 'nobody@x.org' });
  assert.strictEqual(res.status, 422);
  assert.deepStrictEqual(res.body.unknown, ['nobody@x.org']);
});

test('webhook creates the case and its pair', async () => {
  const res = await syncCase(t, {
    case_code: 'TB-2026-0001', opportunity_id: 'opp1', case_type: 'GBV', risk_level: 'High',
    client_label: 'Client A.', lawyer_email: 'lawyer@x.org', psychologist_email: 'psych@x.org',
  });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.case_url, 'http://localhost:3000/cases/TB-2026-0001');
  assert.strictEqual(res.body.added, 2);
  const { rows } = await t.pool.query('SELECT client_label_enc FROM cases WHERE case_code = $1', ['TB-2026-0001']);
  assert.ok(!rows[0].client_label_enc.includes('Client A.'), 'client label is stored encrypted');
});

test('sign-in needs the right password and code', async () => {
  const agent = request.agent(t.app);
  const page = await agent.get('/login');
  const bad = await agent.post('/login').type('form').send({ _csrf: csrfFrom(page.text), email: 'psych@x.org', password: PASSWORD, code: '000000' });
  assert.strictEqual(bad.status, 401);
  const noCsrf = await request(t.app).post('/login').type('form').send({ email: 'psych@x.org', password: PASSWORD, code: '000000' });
  assert.strictEqual(noCsrf.status, 403);
});

test('five wrong attempts lock the account', async () => {
  const victim = await makeUser(t, { name: 'Lock Me', email: 'lock@x.org', role: 'lawyer' });
  const agent = request.agent(t.app);
  const page = await agent.get('/login');
  const csrf = csrfFrom(page.text);
  for (let i = 0; i < 5; i++) {
    await agent.post('/login').type('form').send({ _csrf: csrf, email: victim.email, password: 'wrong password here', code: '123456' });
  }
  const { rows } = await t.pool.query('SELECT locked_until FROM users WHERE id = $1', [victim.id]);
  assert.ok(rows[0].locked_until && new Date(rows[0].locked_until) > new Date());
  const right = await agent.post('/login').type('form').send({ _csrf: csrf, email: victim.email, password: PASSWORD, code: authenticator.generate(victim.secret) });
  assert.strictEqual(right.status, 401, 'locked account refuses even the right password');
});

let lawyerAgent;
let psychAgent;
let lawyer2Agent;

test('lawyer writes a legal note; psychologist writes a clinical note', async () => {
  lawyerAgent = await login(t, people.lawyer);
  psychAgent = await login(t, people.psych);
  let page = await lawyerAgent.get('/cases/TB-2026-0001');
  assert.strictEqual(page.status, 200);
  let res = await lawyerAgent.post('/cases/TB-2026-0001/notes').type('form').send({ _csrf: csrfFrom(page.text), category: 'legal', body: 'Court strategy: SECRET-LEGAL' });
  assert.strictEqual(res.status, 302);
  // A lawyer cannot write a clinical note.
  res = await lawyerAgent.post('/cases/TB-2026-0001/notes').type('form').send({ _csrf: csrfFrom(page.text), category: 'clinical', body: 'nope' });
  assert.strictEqual(res.status, 404);
  page = await psychAgent.get('/cases/TB-2026-0001');
  res = await psychAgent.post('/cases/TB-2026-0001/notes').type('form').send({ _csrf: csrfFrom(page.text), category: 'clinical', body: 'Session notes: SECRET-CLINICAL' });
  assert.strictEqual(res.status, 302);
  const { rows } = await t.pool.query('SELECT body_enc FROM notes');
  assert.ok(rows.every((r) => !r.body_enc.includes('SECRET')), 'notes are encrypted in the database');
});

test('each professional only sees their own discipline', async () => {
  const l = await lawyerAgent.get('/cases/TB-2026-0001');
  assert.ok(l.text.includes('SECRET-LEGAL'));
  assert.ok(!l.text.includes('SECRET-CLINICAL'));
  const p = await psychAgent.get('/cases/TB-2026-0001');
  assert.ok(p.text.includes('SECRET-CLINICAL'));
  assert.ok(!p.text.includes('SECRET-LEGAL'));
});

test('someone not on the case gets "not found"', async () => {
  lawyer2Agent = await login(t, people.lawyer2);
  const other = lawyer2Agent;
  const res = await other.get('/cases/TB-2026-0001');
  assert.strictEqual(res.status, 404);
  const list = await other.get('/cases');
  assert.ok(!list.text.includes('TB-2026-0001'));
});

test('documents are encrypted at rest and only the right people can download', async () => {
  const page = await lawyerAgent.get('/cases/TB-2026-0001');
  const up = await lawyerAgent.post('/cases/TB-2026-0001/documents')
    .field('_csrf', csrfFrom(page.text)).field('category', 'legal')
    .attach('file', Buffer.from('PLAINTEXT-EVIDENCE'), { filename: 'court-filing.txt', contentType: 'text/plain' });
  assert.strictEqual(up.status, 302);
  const { rows } = await t.pool.query('SELECT id, content_enc FROM documents');
  assert.ok(!rows[0].content_enc.toString('latin1').includes('PLAINTEXT-EVIDENCE'));
  const dl = await lawyerAgent.get(`/cases/TB-2026-0001/documents/${rows[0].id}`);
  assert.strictEqual(dl.status, 200);
  assert.strictEqual(dl.text, 'PLAINTEXT-EVIDENCE');
  const denied = await psychAgent.get(`/cases/TB-2026-0001/documents/${rows[0].id}`);
  assert.strictEqual(denied.status, 404);
});

test('re-syncing a new lawyer from GHL moves access over', async () => {
  const res = await syncCase(t, { case_code: 'TB-2026-0001', lawyer_email: 'lawyer2@x.org' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.added, 1);
  assert.strictEqual(res.body.removed, 1);
  const old = await lawyerAgent.get('/cases/TB-2026-0001');
  assert.strictEqual(old.status, 404);
  // Same agent as before: the authenticator code from that sign-in cannot be reused.
  const now = await lawyer2Agent.get('/cases/TB-2026-0001');
  assert.ok(now.text.includes('SECRET-LEGAL'));
  // Psychologist untouched because psychologist_email was not sent.
  const p = await psychAgent.get('/cases/TB-2026-0001');
  assert.strictEqual(p.status, 200);
});

test('coordinator sees the case but not clinical notes until a senior grants it', async () => {
  const coord = await login(t, people.coord);
  let res = await coord.get('/cases/TB-2026-0001');
  assert.strictEqual(res.status, 200);
  assert.ok(!res.text.includes('SECRET-CLINICAL'));
  const senior = await login(t, people.seniorPsych);
  const page = await senior.get('/cases/TB-2026-0001');
  assert.ok(page.text.includes('SECRET-CLINICAL'), 'senior psychologist supervises clinical notes');
  const g = await senior.post('/cases/TB-2026-0001/grants').type('form').send({ _csrf: csrfFrom(page.text), category: 'clinical', user_id: people.coord.id, days: 3, reason: 'Monthly review' });
  assert.strictEqual(g.status, 302);
  res = await coord.get('/cases/TB-2026-0001');
  assert.ok(res.text.includes('SECRET-CLINICAL'));
});

test('executive director needs emergency access with a reason', async () => {
  const ed = await login(t, people.ed);
  let page = await ed.get('/cases/TB-2026-0001');
  assert.ok(!page.text.includes('SECRET-LEGAL'));
  assert.ok(page.text.includes('Emergency access'));
  const short = await ed.post('/cases/TB-2026-0001/emergency').type('form').send({ _csrf: csrfFrom(page.text), reason: 'because' });
  assert.strictEqual(short.status, 400);
  await ed.post('/cases/TB-2026-0001/emergency').type('form').send({ _csrf: csrfFrom(page.text), reason: 'Client reported in danger and both professionals are unreachable tonight.' });
  page = await ed.get('/cases/TB-2026-0001');
  assert.ok(page.text.includes('SECRET-LEGAL') && page.text.includes('SECRET-CLINICAL'));
  const { rows } = await t.pool.query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'emergency.access'");
  assert.strictEqual(rows[0].n, 1);
});

test('system admin manages people but cannot open cases', async () => {
  const admin = await login(t, people.admin);
  const res = await admin.get('/cases/TB-2026-0001');
  assert.strictEqual(res.status, 404);
  const users = await admin.get('/admin/users');
  assert.strictEqual(users.status, 200);
  const created = await admin.post('/admin/users').type('form').send({ _csrf: csrfFrom(users.text), name: 'New Social Worker', email: 'sw@x.org', role: 'social_worker' });
  assert.strictEqual(created.status, 200);
  const link = /\/setup\/([A-Za-z0-9_-]+)/.exec(created.text)[1];

  // The new person completes setup with the link.
  const agent = request.agent(t.app);
  const setupPage = await agent.get(`/setup/${link}`);
  assert.strictEqual(setupPage.status, 200);
  const secret = /<code class="key">([A-Z2-7]+)<\/code>/.exec(setupPage.text)[1];
  const done = await agent.post(`/setup/${link}`).type('form').send({
    _csrf: csrfFrom(setupPage.text), password: 'river lantern 47 mango', password2: 'river lantern 47 mango', code: authenticator.generate(secret),
  });
  assert.strictEqual(done.status, 200);
  assert.ok(done.text.includes('Account ready'));
  const reuse = await request(t.app).get(`/setup/${link}`);
  assert.strictEqual(reuse.status, 410, 'setup links work once');
});

test('offboarding webhook ends access and sessions at once', async () => {
  const res = await request(t.app).post('/api/ghl/user-deactivate').set('X-Balance-Secret', t.config.ghl.webhookSecret).send({ email: 'psych@x.org' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.cases_removed, 1);
  const after = await psychAgent.get('/cases/TB-2026-0001');
  assert.strictEqual(after.status, 302, 'signed out');
});

test('GHL launch issues a single-use sign-in link for the right sub-account only', async () => {
  const wrong = await request(t.app).post('/ghl/launch').send({ payload: encryptSsoPayload({ userId: 'g-1', email: 'coord@x.org', activeLocation: 'other' }, 'test-shared-secret') });
  assert.strictEqual(wrong.status, 403);
  const forged = await request(t.app).post('/ghl/launch').send({ payload: encryptSsoPayload({ userId: 'g-1', email: 'coord@x.org', activeLocation: 'loc-client-services' }, 'guess') });
  assert.strictEqual(forged.status, 400);
  const ok = await request(t.app).post('/ghl/launch').send({ payload: encryptSsoPayload({ userId: 'g-1', email: 'coord@x.org', activeLocation: 'loc-client-services' }, 'test-shared-secret') });
  assert.strictEqual(ok.status, 200);
  assert.match(ok.body.url, /\/login\?launch=/);
  const page = await request(t.app).get(new URL(ok.body.url).pathname + new URL(ok.body.url).search);
  assert.ok(page.text.includes('value="coord@x.org"'), 'email is pre-filled from GHL');
  const frame = await request(t.app).get('/ghl/launch');
  assert.match(frame.headers['content-security-policy'], /frame-ancestors https:\/\/app\.gohighlevel\.com/);
  const other = await request(t.app).get('/login');
  assert.match(other.headers['content-security-policy'], /frame-ancestors 'none'/);
});

test('audit log is append-only and its chain verifies', async () => {
  await assert.rejects(t.pool.query("UPDATE audit_events SET action = 'x'"));
  await assert.rejects(t.pool.query('DELETE FROM audit_events'));
  await assert.rejects(t.pool.query("UPDATE notes SET category = 'general'"));
  const chain = await verifyChain(t.pool);
  assert.ok(chain.ok, `chain broken at ${chain.brokenAt}`);
  assert.ok(chain.count > 20);
  await t.pool.query(`INSERT INTO audit_events(action, prev_hash, hash) VALUES ('forged', 'x', 'y')`);
  const after = await verifyChain(t.pool);
  assert.strictEqual(after.ok, false);
});
