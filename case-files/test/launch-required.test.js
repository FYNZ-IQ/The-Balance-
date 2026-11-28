'use strict';

const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { authenticator } = require('otplib');
const { setup, makeUser, login, csrfFrom, PASSWORD } = require('./helpers');
const { encryptSsoPayload } = require('../src/ghl');

test('with REQUIRE_GHL_LAUNCH, sign-in only works after opening from GHL', async () => {
  const t = await setup({ REQUIRE_GHL_LAUNCH: 'true' });
  try {
    const u = await makeUser(t, { name: 'Coord', email: 'coord@x.org', role: 'case_coordinator' });
    const direct = await request(t.app).get('/login');
    assert.ok(direct.text.includes('Open <b>Case Files</b> from the menu'));
    // A launch token issued to someone else does not let this person in.
    await makeUser(t, { name: 'Other', email: 'other@x.org', role: 'lawyer' });
    const otherLaunch = await request(t.app).post('/ghl/launch').send({ payload: encryptSsoPayload({ userId: 'g-8', email: 'other@x.org', activeLocation: 'loc-client-services' }, 'test-shared-secret') });
    const otherToken = new URL(otherLaunch.body.url).searchParams.get('launch');
    const agent = request.agent(t.app);
    const lp = await agent.get(`/login?launch=${otherToken}`);
    const refused = await agent.post('/login').type('form').send({ _csrf: csrfFrom(lp.text), email: u.email, password: PASSWORD, code: authenticator.generate(u.secret), launch: otherToken });
    assert.strictEqual(refused.status, 401);

    const ok = await request(t.app).post('/ghl/launch').send({ payload: encryptSsoPayload({ userId: 'g-9', email: 'coord@x.org', activeLocation: 'loc-client-services' }, 'test-shared-secret') });
    const token = new URL(ok.body.url).searchParams.get('launch');
    const signedIn = await login(t, u, { launch: token });
    const cases = await signedIn.get('/cases');
    assert.strictEqual(cases.status, 200);
  } finally {
    await t.pool.end();
  }
});
