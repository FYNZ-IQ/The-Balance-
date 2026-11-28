'use strict';

// Who may read and write each part of a case file.
// This is the single place the access rules live; routes call these functions only.

const CATEGORIES = ['narrative', 'legal', 'clinical', 'safety_plan', 'visit', 'general'];

const CATEGORY_LABELS = {
  narrative: 'Case story',
  legal: 'Legal notes',
  clinical: 'Clinical notes',
  safety_plan: 'Safety plan',
  visit: 'Visit reports',
  general: 'General',
};

// What a case team member can read, by their role on the case.
const MEMBER_READ = {
  lawyer: ['narrative', 'legal', 'safety_plan', 'visit', 'general'],
  psychologist: ['narrative', 'clinical', 'safety_plan', 'visit', 'general'],
  social_worker: ['narrative', 'safety_plan', 'visit', 'general'],
  mediator: ['narrative', 'visit', 'general'],
  interpreter: ['visit', 'general'],
};

// What each organisation-wide role can read on every case.
const ROLE_READ_ALL = {
  case_coordinator: ['narrative', 'safety_plan', 'visit', 'general'],
  senior_lawyer: ['narrative', 'legal', 'safety_plan', 'general'],
  senior_psychologist: ['narrative', 'clinical', 'safety_plan', 'general'],
};

// Who may write in each category (on top of being able to read it).
const WRITERS = {
  legal: ['lawyer', 'senior_lawyer'],
  clinical: ['psychologist', 'senior_psychologist'],
};

// Roles that can see the list of all cases (code, type, status, team), without content.
const SEES_ALL_CASES = ['case_coordinator', 'senior_lawyer', 'senior_psychologist', 'executive_director'];

/**
 * ctx = {
 *   user: { id, role },
 *   memberships: [{ role_on_case }]    // the user's active rows for this case
 *   grants: [{ categories, kind }]     // the user's active, unexpired grants for this case
 * }
 */
function readableCategories(ctx) {
  const set = new Set();
  const role = ctx.user.role;
  if (role === 'system_admin') return set; // runs accounts, never reads case content
  for (const c of ROLE_READ_ALL[role] || []) set.add(c);
  for (const m of ctx.memberships || []) for (const c of MEMBER_READ[m.role_on_case] || []) set.add(c);
  for (const g of ctx.grants || []) for (const c of g.categories) if (CATEGORIES.includes(c)) set.add(c);
  return set;
}

function canOpenCase(ctx) {
  if (ctx.user.role === 'system_admin') return false;
  if (SEES_ALL_CASES.includes(ctx.user.role)) return true;
  return (ctx.memberships || []).length > 0 || (ctx.grants || []).length > 0;
}

function canRead(ctx, category) {
  return readableCategories(ctx).has(category);
}

function canWrite(ctx, category) {
  if (!canRead(ctx, category)) return false;
  const role = ctx.user.role;
  // Emergency access is read-only, and the Executive Director never writes notes.
  if (role === 'executive_director' || role === 'system_admin') return false;
  const fromGrantOnly = !readableWithoutGrants(ctx).has(category);
  if (fromGrantOnly) return false;
  const writers = WRITERS[category];
  if (!writers) return true;
  if (writers.includes(role)) return true;
  return (ctx.memberships || []).some((m) => writers.includes(m.role_on_case));
}

function readableWithoutGrants(ctx) {
  return readableCategories({ ...ctx, grants: [] });
}

// A senior may let another person read their discipline's notes on a case.
function grantableCategories(user) {
  if (user.role === 'senior_lawyer') return ['legal'];
  if (user.role === 'senior_psychologist') return ['clinical'];
  return [];
}

function canUseEmergencyAccess(user) {
  return user.role === 'executive_director';
}

function canManageUsers(user) {
  return user.role === 'system_admin';
}

function canViewAudit(user) {
  return user.role === 'system_admin' || user.role === 'executive_director';
}

function seesAllCases(user) {
  return SEES_ALL_CASES.includes(user.role);
}

module.exports = {
  CATEGORIES,
  CATEGORY_LABELS,
  readableCategories,
  canOpenCase,
  canRead,
  canWrite,
  grantableCategories,
  canUseEmergencyAccess,
  canManageUsers,
  canViewAudit,
  seesAllCases,
};
