// Aegis — Enterprise Knowledge Intelligence & Secure AI Assistant
// Express server: REST API + static UI.
require('./env');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');

const { ingestAll, loadDocument, sha256 } = require('./ingest');
const { RagEngine } = require('./ragEngine');
const { AuditLog } = require('./audit');
const { describeAccess, canAccess, canUpload, profileOf, SENSITIVITY_ORDER } = require('./rbac');
const { RULES } = require('./governance');
const { DEPARTMENTS } = require('./taxonomy');
const llm = require('./llm');
const db = require('./db');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const RUNTIME = path.join(DATA, 'runtime');
const UPLOADS = path.join(RUNTIME, 'uploads');
const MANIFEST = path.join(RUNTIME, 'uploads.json');
const PORT = Number(process.env.PORT || 3000);

fs.mkdirSync(UPLOADS, { recursive: true });

const settings = { strictClassification: false };
const audit = new AuditLog(path.join(RUNTIME, 'audit.jsonl'), { sink: db.logAudit });
let kb; let engine;

async function boot() {
  kb = await ingestAll(DATA);
  engine = new RagEngine(kb, audit, settings);
  console.log(`  ✓ Indexed ${kb.chunks.length} chunks (${kb.clusters.size} distinct policies) in ${kb.ingestMs} ms`);
}

// ---------------- sessions (identity bound to users table, never to chat)
const sessions = new Map();
const SESSION_TTL = 8 * 60 * 60 * 1000;
function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const s = sessions.get(token);
  if (!s || Date.now() - s.created > SESSION_TTL) return res.status(401).json({ error: 'Not signed in' });
  const user = kb.users.find(u => u.id === s.userId);
  if (!user || profileOf(user).tier === 'disabled') { sessions.delete(token); return res.status(403).json({ error: 'Account disabled' }); }
  // simple rate limit: 40 requests / minute / session
  const now = Date.now(); s.hits = (s.hits || []).filter(t => now - t < 60000); s.hits.push(now);
  if (s.hits.length > 40) return res.status(429).json({ error: 'Too many requests — slow down a little.' });
  req.user = user; req.session = s; next();
}
const adminOnly = (req, res, next) => profileOf(req.user).tier === 'admin' ? next() : res.status(403).json({ error: 'Enterprise Administrator only' });

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; script-src 'self'; connect-src 'self'",
  });
  next();
});
app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(ROOT, 'public')));

// ---------------- public
app.get('/api/health', (req, res) => res.json({ ok: true, chunks: kb.chunks.length }));
app.get('/api/users', (req, res) => res.json(kb.users.map(u => ({ ...u, access: describeAccess(u) }))));
app.post('/api/login', (req, res) => {
  const user = kb.users.find(u => u.id === req.body?.userId);
  if (!user) return res.status(404).json({ error: 'Unknown user' });
  if (profileOf(user).tier === 'disabled') {
    audit.log({ user: user.id, userName: user.name, query: '(sign-in attempt)', outcome: 'denied', detail: 'Disabled account', guardrail: 'identity' });
    return res.status(403).json({ error: `${user.name}'s account is disabled. Access to enterprise knowledge has been revoked.` });
  }
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { userId: user.id, created: Date.now(), lastTopic: null });
  audit.log({ user: user.id, userName: user.name, query: '(sign-in)', outcome: 'signed_in', guardrail: 'identity' });
  res.json({ token, user: { ...user, access: describeAccess(user) } });
});

// ---------------- authenticated
app.post('/api/logout', auth, (req, res) => { for (const [k, v] of sessions) if (v === req.session) sessions.delete(k); res.json({ ok: true }); });
app.get('/api/me', auth, (req, res) => res.json({ user: { ...req.user, access: describeAccess(req.user) }, settings, llm: llm.describe() }));

app.post('/api/chat', auth, async (req, res) => {
  const message = String(req.body?.message || '').trim();
  if (!message) return res.status(400).json({ error: 'Empty message' });
  try { res.json(await engine.handle({ user: req.user, session: req.session, message })); }
  catch (e) { console.error(e); res.status(500).json({ error: 'Something went wrong processing that question.' }); }
});

function visible(user) {
  return kb.chunks.map(c => {
    const eff = engine.effectiveSensitivity(c);
    return { c, eff, ok: canAccess(user, c, eff).allowed };
  });
}

app.get('/api/records', auth, (req, res) => {
  const { dept, trust, q, sens } = req.query;
  const all = visible(req.user);
  let rows = all.filter(r => r.ok).map(r => r.c);
  if (dept) rows = rows.filter(c => c.department === dept);
  if (sens) rows = rows.filter(c => c.sensitivity === sens);
  if (trust) rows = rows.filter(c => c.trustLevel === trust);
  if (q) { const t = String(q).toLowerCase(); rows = rows.filter(c => (c.title + ' ' + c.body + ' ' + c.topicLabel).toLowerCase().includes(t)); }
  const isAdmin = profileOf(req.user).tier === 'admin';
  res.json({
    total: rows.length, withheld: all.filter(r => !r.ok).length,
    records: rows.slice(0, 400).map(c => ({
      id: c.id, title: c.title, department: c.department, docType: c.docType, category: c.category, sensitivity: c.sensitivity,
      source: c.source, sourceName: c.sourceName, topicLabel: c.topicLabel, body: c.body, owner: c.owner, reviewCycle: c.reviewCycle,
      trust: c.trust, trustLevel: c.trustLevel, repoTrustFlag: c.repoTrustFlag, flags: c.flags,
      quarantined: isAdmin ? c.quarantined : c.quarantined.map(() => ({ sentence: '[hidden — visible to administrators]', reason: 'quarantined' })),
      uploadedBy: c.uploadedBy, uploadedAt: c.uploadedAt,
    })),
  });
});

app.get('/api/stats', auth, (req, res) => {
  const rows = visible(req.user).filter(r => r.ok).map(r => r.c);
  const count = (fn) => rows.reduce((m, c) => { const k = fn(c); m[k] = (m[k] || 0) + 1; return m; }, {});
  const flagCounts = {}; for (const c of rows) for (const f of c.flags) flagCounts[f] = (flagCounts[f] || 0) + 1;
  const clusterKeys = new Set(rows.map(c => c.bodyKey));
  const clusters = [...clusterKeys].map(k => kb.cluster(k));
  const conflicts = [];
  const byTopic = {}; for (const cl of clusters) (byTopic[cl.topic] = byTopic[cl.topic] || []).push(cl);
  for (const [topic, list] of Object.entries(byTopic)) if (list.length > 1 && topic !== 'general') conflicts.push({ topic, label: kb.byId.get(list[0].members[0]).topicLabel, versions: list.length });
  const repoVsAudit = {};
  for (const c of rows.filter(c => c.repoTrustFlag)) { const k = `${c.repoTrustFlag} → ${c.trustLevel}`; repoVsAudit[k] = (repoVsAudit[k] || 0) + 1; }
  res.json({
    totals: {
      chunks: rows.length, allChunks: kb.chunks.length, distinctPolicies: clusterKeys.size,
      repository: rows.filter(c => c.source === 'repository').length, pdfs: rows.filter(c => c.source === 'pdf').length, uploads: rows.filter(c => c.source === 'upload').length,
      injectionsStripped: rows.filter(c => c.quarantined.length).length, quarantinedSentences: rows.reduce((a, c) => a + c.quarantined.length, 0),
      withGovernanceWarnings: rows.filter(c => c.flags.some(f => !['CLASSIFICATION_INCONSISTENT', 'REPO_FLAG_DISAGREES', 'CATEGORY_MISMATCH'].includes(f))).length,
      repoFlagDisagrees: flagCounts.REPO_FLAG_DISAGREES || 0, categoryMismatch: flagCounts.CATEGORY_MISMATCH || 0,
      inconsistentClassification: clusters.filter(cl => cl.sensitivities.length > 1).length,
      avgTrust: rows.length ? Math.round(rows.reduce((a, c) => a + c.trust, 0) / rows.length) : 0,
    },
    byDepartment: count(c => c.department), bySensitivity: count(c => c.sensitivity), byTrustLevel: count(c => c.trustLevel),
    byRepoFlag: count(c => c.repoTrustFlag || 'n/a (PDF/upload)'), repoVsAudit,
    flags: RULES.map(r => ({ id: r.id, label: r.label, severity: r.severity, count: flagCounts[r.id] || 0, message: r.message })).filter(f => f.count),
    conflicts, ingestLog: kb.ingestLog, ingestMs: kb.ingestMs, settings, llm: llm.describe(),
  });
});

// ---------------- incremental document upload
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
async function ingestBuffer({ buffer, originalName, department, sensitivity, user }) {
  const ext = path.extname(originalName).toLowerCase();
  if (!['.pdf', '.txt', '.md'].includes(ext)) return { status: 400, body: { error: 'Only PDF, TXT or MD files are supported.' } };
  if (!DEPARTMENTS.includes(department)) return { status: 400, body: { error: 'Choose a valid department.' } };
  if (!SENSITIVITY_ORDER.includes(sensitivity)) return { status: 400, body: { error: 'Choose a valid sensitivity.' } };
  const perm = canUpload(user, department);
  if (!perm.allowed) return { status: 403, body: { error: perm.reason } };
  const hash = sha256(buffer);
  if (kb.fileHashes.has(hash)) return { status: 200, body: { duplicate: true, message: `Already indexed (identical to ${kb.fileHashes.get(hash)}). SHA-256 deduplication skipped re-indexing.`, total: kb.chunks.length } };
  const storedAs = `${hash.slice(0, 16)}${ext}`;
  fs.writeFileSync(path.join(UPLOADS, storedAs), buffer);
  const meta = { storedAs, originalName: path.basename(originalName).replace(/[^\w.\- ()]/g, '_'), department, sensitivity, uploadedBy: user.id, uploadedAt: new Date().toISOString() };
  const before = kb.chunks.length; const t0 = Date.now();
  let chunks;
  try { chunks = await loadDocument(path.join(UPLOADS, storedAs), { ...meta, source: 'upload' }); }
  catch (e) { fs.unlinkSync(path.join(UPLOADS, storedAs)); return { status: 400, body: { error: `Could not read the file: ${e.message}` } }; }
  if (!chunks.length || !chunks.some(c => c.body.length > 20)) { fs.unlinkSync(path.join(UPLOADS, storedAs)); return { status: 400, body: { error: 'No readable text found in that file.' } }; }
  kb.add(chunks);
  const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : [];
  manifest.push(meta); fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
  try { await db.saveUpload(meta, buffer); } catch (e) { console.error('  ! upload not persisted to Postgres:', e.message); }
  audit.log({ user: user.id, userName: user.name, query: `(upload) ${meta.originalName}`, outcome: 'indexed', detail: `${chunks.length} chunk(s); ${chunks.reduce((a, c) => a + c.quarantined.length, 0)} injected sentence(s) quarantined`, guardrail: 'ingestion' });
  return { status: 200, body: {
    indexed: chunks.length, before, total: kb.chunks.length, ms: Date.now() - t0,
    chunks: chunks.map(c => ({ id: c.id, title: c.title, topicLabel: c.topicLabel, department: c.department, sensitivity: c.sensitivity, trust: c.trust, trustLevel: c.trustLevel, flags: c.flags, quarantined: c.quarantined, body: c.body })),
  } };
}

app.post('/api/documents', auth, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received.' });
  const r = await ingestBuffer({ buffer: req.file.buffer, originalName: req.file.originalname, department: req.body.department, sensitivity: req.body.sensitivity, user: req.user });
  res.status(r.status).json(r.body);
});

// sample "newly introduced" documents shipped with the project, for live demos
const DEMO = path.join(DATA, 'demo_uploads');
app.get('/api/demo-documents', auth, (req, res) => {
  const files = fs.existsSync(DEMO) ? fs.readdirSync(DEMO).filter(f => /\.(pdf|txt|md)$/i.test(f)).sort() : [];
  res.json(files.map(f => ({ name: f, indexed: kb.fileHashes.has(sha256(fs.readFileSync(path.join(DEMO, f)))) })));
});
app.post('/api/demo-documents/:name', auth, async (req, res) => {
  const name = path.basename(req.params.name);
  const p = path.join(DEMO, name);
  if (!fs.existsSync(p)) return res.status(404).json({ error: 'Sample not found' });
  const r = await ingestBuffer({ buffer: fs.readFileSync(p), originalName: name, department: req.body?.department, sensitivity: req.body?.sensitivity || 'Internal', user: req.user });
  res.status(r.status).json(r.body);
});

// ---------------- admin
app.get('/api/audit', auth, adminOnly, (req, res) => res.json(audit.recent(300)));
app.post('/api/settings', auth, adminOnly, (req, res) => {
  if (typeof req.body?.strictClassification === 'boolean') settings.strictClassification = req.body.strictClassification;
  audit.log({ user: req.user.id, userName: req.user.name, query: '(settings)', outcome: 'changed', detail: `strictClassification=${settings.strictClassification}`, guardrail: 'admin' });
  res.json(settings);
});
app.post('/api/reset-uploads', auth, adminOnly, async (req, res) => {
  for (const f of fs.readdirSync(UPLOADS)) fs.unlinkSync(path.join(UPLOADS, f));
  if (fs.existsSync(MANIFEST)) fs.unlinkSync(MANIFEST);
  await db.clearUploads();
  await boot();
  audit.log({ user: req.user.id, userName: req.user.name, query: '(reset uploads)', outcome: 'reset', guardrail: 'admin' });
  res.json({ ok: true, total: kb.chunks.length });
});

app.use((req, res) => res.status(404).sendFile(path.join(ROOT, 'public', 'index.html')));

async function start() {
  if (db.enabled()) {
    await db.init();
    const n = await db.restoreUploads(UPLOADS, MANIFEST);
    audit.entries = await db.recentAudit(1000);
    console.log(`  ✓ Postgres connected — restored ${n} upload(s), ${audit.entries.length} audit entries`);
  }
  await boot();
}

start().then(() => {
  app.listen(PORT, () => {
    console.log(`\n  🛡  Aegis is running →  http://localhost:${PORT}\n  Synthesis mode: ${llm.describe().mode}\n  Storage: ${db.enabled() ? 'Postgres (DATABASE_URL)' : 'local files'}\n`);
  });
}).catch(e => { console.error('Failed to start:', e); process.exit(1); });

module.exports = { app };
