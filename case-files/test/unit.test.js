'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { makeCipher } = require('../src/crypto');
const policy = require('../src/policy');
const { decryptSsoPayload, encryptSsoPayload, parseCaseSync } = require('../src/ghl');
const { checkPasswordPolicy } = require('../src/auth');

test('field encryption round-trips and is bound to its context', () => {
  const keys = { 1: crypto.randomBytes(32), 2: crypto.randomBytes(32) };
  const c1 = makeCipher(keys, '1');
  const enc = c1.encryptText('ሰላም — confidential', 'note:1:5');
  assert.notStrictEqual(enc, 'ሰላም — confidential');
  assert.strictEqual(c1.decryptText(enc, 'note:1:5'), 'ሰላም — confidential');
  assert.throws(() => c1.decryptText(enc, 'note:2:5'));
  // Old data stays readable after a key change.
  const c2 = makeCipher(keys, '2');
  assert.strictEqual(c2.decryptText(enc, 'note:1:5'), 'ሰላም — confidential');
  const blob = c2.encryptBytes(Buffer.from('file-bytes'), 'doc:1:1');
  assert.strictEqual(c1.decryptBytes(blob, 'doc:1:1').toString(), 'file-bytes');
});

test('lawyers read legal but not clinical notes, psychologists the reverse', () => {
  const lawyer = { user: { id: 1, role: 'lawyer' }, memberships: [{ role_on_case: 'lawyer' }], grants: [] };
  const psych = { user: { id: 2, role: 'psychologist' }, memberships: [{ role_on_case: 'psychologist' }], grants: [] };
  assert.ok(policy.canRead(lawyer, 'legal'));
  assert.ok(!policy.canRead(lawyer, 'clinical'));
  assert.ok(policy.canRead(psych, 'clinical'));
  assert.ok(!policy.canRead(psych, 'legal'));
  assert.ok(policy.canWrite(lawyer, 'legal'));
  assert.ok(!policy.canWrite(psych, 'legal'));
});

test('non-members cannot open a case; admins never see content', () => {
  const outsider = { user: { id: 3, role: 'lawyer' }, memberships: [], grants: [] };
  assert.ok(!policy.canOpenCase(outsider));
  const admin = { user: { id: 4, role: 'system_admin' }, memberships: [], grants: [] };
  assert.ok(!policy.canOpenCase(admin));
  assert.strictEqual(policy.readableCategories(admin).size, 0);
});

test('coordinator needs a grant for clinical notes, and grants are read-only', () => {
  const coord = { user: { id: 5, role: 'case_coordinator' }, memberships: [], grants: [] };
  assert.ok(policy.canOpenCase(coord));
  assert.ok(!policy.canRead(coord, 'clinical'));
  const granted = { ...coord, grants: [{ categories: ['clinical'], kind: 'senior_grant' }] };
  assert.ok(policy.canRead(granted, 'clinical'));
  assert.ok(!policy.canWrite(granted, 'clinical'));
});

test('executive director sees nothing until emergency access, then reads only', () => {
  const ed = { user: { id: 6, role: 'executive_director' }, memberships: [], grants: [] };
  assert.ok(policy.canOpenCase(ed));
  assert.strictEqual(policy.readableCategories(ed).size, 0);
  const em = { ...ed, grants: [{ categories: policy.CATEGORIES, kind: 'emergency' }] };
  assert.ok(policy.canRead(em, 'clinical'));
  assert.ok(!policy.canWrite(em, 'general'));
});

test('interpreters see only general and visit sections', () => {
  const i = { user: { id: 7, role: 'interpreter' }, memberships: [{ role_on_case: 'interpreter' }], grants: [] };
  assert.deepStrictEqual([...policy.readableCategories(i)].sort(), ['general', 'visit']);
});

test('GHL sign-on payload decrypts with the shared secret only', () => {
  const p = encryptSsoPayload({ userId: 'u1', email: 'a@b.org', activeLocation: 'loc' }, 'secret-1');
  assert.deepStrictEqual(decryptSsoPayload(p, 'secret-1'), { userId: 'u1', email: 'a@b.org', activeLocation: 'loc' });
  assert.throws(() => decryptSsoPayload(p, 'secret-2'));
  assert.throws(() => decryptSsoPayload('not-a-payload', 'secret-1'));
});

test('case sync payload is validated', () => {
  assert.ok(parseCaseSync({}).error);
  assert.ok(parseCaseSync({ case_code: "x'; drop" }).error);
  const p = parseCaseSync({ case_code: 'tb-2026-0001', lawyer_email: 'L@X.ORG', psychologist_email: '' });
  assert.strictEqual(p.caseCode, 'TB-2026-0001');
  assert.deepStrictEqual(p.team, { lawyer: 'l@x.org', psychologist: null });
});

test('password policy', () => {
  assert.ok(checkPasswordPolicy('short').length);
  assert.ok(checkPasswordPolicy('password1234').length);
  assert.ok(checkPasswordPolicy('almaz.tesfaye-2026!', { email: 'almaz@x.org' }).length);
  assert.deepStrictEqual(checkPasswordPolicy('river lantern 47 mango'), []);
});
