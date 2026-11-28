'use strict';

const { sha256 } = require('./crypto');

const GENESIS = '0'.repeat(64);

// JSONB reorders object keys, so hash a canonical form with sorted keys.
function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    return Object.keys(v).sort().reduce((o, k) => ((o[k] = canonical(v[k])), o), {});
  }
  return v;
}

const num = (v) => (v === null || v === undefined ? null : Number(v));

function rowHash(prevHash, e) {
  return sha256(
    JSON.stringify(canonical([prevHash, e.at, num(e.user_id), e.action, num(e.case_id), e.target ?? null, e.ip ?? null, e.detail ?? {}]))
  );
}

// Writes one audit event. An advisory lock serialises writers so the hash chain stays linear.
async function audit(pool, { userId = null, action, caseId = null, target = null, ip = null, detail = {} }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(424242)');
    const prev = await client.query('SELECT hash FROM audit_events ORDER BY id DESC LIMIT 1');
    const prevHash = prev.rows[0]?.hash || GENESIS;
    const at = new Date().toISOString();
    const e = { at, user_id: userId, action, case_id: caseId, target, ip, detail };
    const hash = rowHash(prevHash, e);
    await client.query(
      `INSERT INTO audit_events(at, user_id, action, case_id, target, ip, detail, prev_hash, hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [at, userId, action, caseId, target, ip, detail, prevHash, hash]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Re-computes the whole chain. Returns { ok, count, brokenAt }.
async function verifyChain(pool) {
  const { rows } = await pool.query(
    `SELECT id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
            user_id, action, case_id, target, ip, detail, prev_hash, hash
       FROM audit_events ORDER BY id`
  );
  let prev = GENESIS;
  for (const r of rows) {
    const e = {
      at: r.at,
      user_id: r.user_id === null ? null : Number(r.user_id),
      action: r.action,
      case_id: r.case_id === null ? null : Number(r.case_id),
      target: r.target,
      ip: r.ip,
      detail: r.detail,
    };
    if (r.prev_hash !== prev || rowHash(prev, e) !== r.hash) {
      return { ok: false, count: rows.length, brokenAt: Number(r.id) };
    }
    prev = r.hash;
  }
  return { ok: true, count: rows.length, brokenAt: null };
}

module.exports = { audit, verifyChain };
