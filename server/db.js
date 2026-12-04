// Optional Postgres persistence (e.g. Neon). Enabled only when DATABASE_URL is set;
// otherwise the app keeps using local files under data/runtime (offline / tests).
const fs = require('fs');
const path = require('path');

const URL = process.env.DATABASE_URL || '';
let pool = null;

function enabled() { return !!URL; }

async function init() {
  if (!URL) return false;
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: URL, ssl: { rejectUnauthorized: true }, max: 5 });
  pool.on('error', e => console.error('  ! Postgres pool error:', e.message));
  await pool.query(`
    CREATE TABLE IF NOT EXISTS uploads (
      stored_as  TEXT PRIMARY KEY,
      meta       JSONB NOT NULL,
      content    BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id    BIGSERIAL PRIMARY KEY,
      ts    TIMESTAMPTZ NOT NULL DEFAULT now(),
      entry JSONB NOT NULL
    );`);
  return true;
}

// Materialise uploads stored in Postgres into the runtime folder so the normal ingestion path picks them up.
async function restoreUploads(uploadsDir, manifestPath) {
  if (!pool) return 0;
  const { rows } = await pool.query('SELECT stored_as, meta, content FROM uploads ORDER BY created_at');
  fs.mkdirSync(uploadsDir, { recursive: true });
  for (const r of rows) fs.writeFileSync(path.join(uploadsDir, r.stored_as), r.content);
  fs.writeFileSync(manifestPath, JSON.stringify(rows.map(r => r.meta), null, 2));
  return rows.length;
}

async function saveUpload(meta, buffer) {
  if (!pool) return;
  await pool.query('INSERT INTO uploads (stored_as, meta, content) VALUES ($1, $2, $3) ON CONFLICT (stored_as) DO NOTHING',
    [meta.storedAs, meta, buffer]);
}

async function clearUploads() { if (pool) await pool.query('DELETE FROM uploads'); }

function logAudit(entry) {
  if (!pool) return;
  pool.query('INSERT INTO audit_log (ts, entry) VALUES ($1, $2)', [entry.ts, entry])
    .catch(e => console.error('  ! audit insert failed:', e.message));
}

async function recentAudit(n = 1000) {
  if (!pool) return [];
  const { rows } = await pool.query('SELECT entry FROM audit_log ORDER BY id DESC LIMIT $1', [n]);
  return rows.map(r => r.entry).reverse();
}

module.exports = { enabled, init, restoreUploads, saveUpload, clearUploads, logAudit, recentAudit };
