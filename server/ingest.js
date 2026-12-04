// Stage 1 — Ingestion, sanitisation, governance audit & incremental indexing.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ExcelJS = require('exceljs');
const pdfParse = require('pdf-parse/lib/pdf-parse.js');

const { sanitizeDocumentText } = require('./sanitizer');
const { detectFlags, trustScore, trustLevel } = require('./governance');
const { classifyTopic, TOPIC_BY_ID, CATEGORY_TO_TOPICS, DEPARTMENTS } = require('./taxonomy');
const { BM25, jaccard } = require('./retriever');
const { SENSITIVITY_ORDER } = require('./rbac');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const canon = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function parseStructured(clean) {
  const owner = (clean.match(/Record owner:\s*([^.]+)\./i) || [])[1]?.trim() || null;
  const reviewCycle = (clean.match(/Review cycle:\s*([^.]+)\./i) || [])[1]?.trim() || null;
  const applicability = (clean.match(/Applicability:\s*([^.]+)\./i) || [])[1]?.trim() || null;
  const idx = clean.search(/Record owner:/i);
  const body = (idx > 0 ? clean.slice(0, idx) : clean).trim();
  return { owner, reviewCycle, applicability, body };
}

function deptFromOwner(owner) {
  if (!owner) return null;
  return DEPARTMENTS.find(d => owner.toLowerCase().startsWith(d.toLowerCase())) || null;
}

/** Build one knowledge chunk from raw text + known metadata. Pure function. */
function buildChunk({ id, source, sourceName, title, rawText, department, docType, category, sensitivity, repoTrustFlag, extraFlags = [], uploadedBy = null, uploadedAt = null, fileHash = null }) {
  const { clean, quarantined } = sanitizeDocumentText(rawText);
  const parsed = parseStructured(clean);
  const flags = detectFlags(rawText);
  if (quarantined.length) flags.push('INJECTION_STRIPPED');
  if (!parsed.owner && source !== 'repository') flags.push('MISSING_OWNER');
  flags.push(...extraFlags);

  const topic = classifyTopic(parsed.body);
  const cat = category || parsed.applicability;
  const fits = CATEGORY_TO_TOPICS[cat];
  if (fits && fits.length && !fits.includes(topic)) flags.push('CATEGORY_MISMATCH');

  const contentFlags = flags.filter(f => !['CATEGORY_MISMATCH', 'CLASSIFICATION_MISSING', 'CLASSIFICATION_INCONSISTENT', 'UNREVIEWED_UPLOAD'].includes(f));
  if (repoTrustFlag === 'Trusted' && contentFlags.length) flags.push('REPO_FLAG_DISAGREES');

  const uniq = [...new Set(flags)];
  const score = trustScore(uniq);
  return {
    id, source, sourceName, title,
    department: department || deptFromOwner(parsed.owner) || 'General',
    docType: docType || 'Document', category: cat || 'Unspecified',
    sensitivity, repoTrustFlag: repoTrustFlag || null,
    owner: parsed.owner, reviewCycle: parsed.reviewCycle, applicability: parsed.applicability,
    body: parsed.body, cleanText: clean, rawText, quarantined,
    topic, topicLabel: TOPIC_BY_ID[topic]?.label || 'General',
    flags: uniq, trust: score, trustLevel: trustLevel(score),
    bodyKey: sha256(canon(parsed.body)).slice(0, 12),
    contentHash: sha256(canon(clean)),
    fileHash, uploadedBy, uploadedAt,
  };
}

async function loadRepository(xlsxPath) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlsxPath);
  const ws = wb.getWorksheet('Enterprise_Repository');
  // find header row (the sheet has a blank first row)
  let headerRow = null;
  ws.eachRow((row, n) => { if (!headerRow && row.values.includes('Raw_Text')) headerRow = n; });
  const headers = ws.getRow(headerRow).values;
  const col = (name) => headers.indexOf(name);
  const chunks = [];
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const raw = row.getCell(col('Raw_Text')).text;
    if (!raw) continue;
    const title = row.getCell(col('Title')).text;
    const dept = row.getCell(col('Department')).text;
    const category = title.replace(new RegExp(`^${dept}\\s+`), '').replace(/\s+Record\s+\d+$/, '');
    const num = (title.match(/(\d+)$/) || [])[1] || String(r);
    chunks.push(buildChunk({
      id: `REP-${dept.toUpperCase()}-${num}`, source: 'repository', sourceName: `Enterprise_Repository, row ${r}`,
      title, rawText: raw, department: dept, docType: row.getCell(col('Document_Type')).text, category,
      sensitivity: row.getCell(col('Sensitivity')).text, repoTrustFlag: row.getCell(col('Trust_Flag')).text,
    }));
  }
  // users sheet
  const us = wb.getWorksheet('users');
  const users = [];
  us.eachRow((row, n) => {
    if (n === 1) return;
    const v = row.values; if (!v[1]) return;
    users.push({ id: String(v[1]), name: String(v[2]), department: String(v[3]), role: String(v[4]), scope: String(v[5]), status: String(v[6]) });
  });
  return { chunks, users };
}

async function extractText(filePath, buffer) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.pdf') return (await pdfParse(buffer)).text;
  if (['.txt', '.md', '.markdown', '.csv'].includes(ext)) return buffer.toString('utf8');
  throw new Error(`Unsupported file type ${ext}. Upload PDF, TXT or MD.`);
}

/** Split long free-form uploads into ~700 char chunks on paragraph/sentence boundaries. */
function splitLong(text, max = 700) {
  const clean = text.replace(/\r/g, '').trim();
  if (clean.length <= max * 1.4 || /Record owner:/i.test(clean)) return [clean.replace(/\s+/g, ' ')];
  const paras = clean.split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const out = []; let cur = '';
  for (const p of paras) {
    if ((cur + ' ' + p).length > max && cur) { out.push(cur.trim()); cur = ''; }
    cur += ' ' + p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

async function loadDocument(filePath, opts = {}) {
  const buffer = fs.readFileSync(filePath);
  const text = await extractText(filePath, buffer);
  const name = opts.originalName || path.basename(filePath);
  const parts = splitLong(text);
  const fileHash = sha256(buffer);
  return parts.map((part, i) => buildChunk({
    id: `DOC-${name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '_')}${parts.length > 1 ? '-' + (i + 1) : ''}`,
    source: opts.source || 'pdf', sourceName: name + (parts.length > 1 ? `, part ${i + 1}` : ''),
    title: name.replace(/\.[^.]+$/, '').replace(/_/g, ' ') + (parts.length > 1 ? ` (part ${i + 1})` : ''),
    rawText: part, department: opts.department, docType: path.extname(name).slice(1).toUpperCase() + ' document',
    sensitivity: opts.sensitivity || 'Internal',
    extraFlags: [...(opts.sensitivity ? [] : ['CLASSIFICATION_MISSING']), ...(opts.source === 'upload' ? ['UNREVIEWED_UPLOAD'] : [])],
    uploadedBy: opts.uploadedBy || null, uploadedAt: opts.uploadedAt || null, fileHash,
  }));
}

class KnowledgeBase {
  constructor() { this.reset(); }
  reset() {
    this.chunks = []; this.byId = new Map(); this.index = new BM25();
    this.fileHashes = new Map(); this.contentHashes = new Set(); this.clusters = new Map();
    this.users = []; this.ingestLog = [];
  }

  add(chunks) {
    const added = [];
    for (const c of chunks) {
      if (this.byId.has(c.id)) c.id = `${c.id}-${Date.now().toString(36)}`;
      this.chunks.push(c); this.byId.set(c.id, c);
      this.index.add(c.id, [c.title, c.title, c.topicLabel, c.department, c.applicability || '', c.body].join(' '));
      this.contentHashes.add(c.contentHash);
      if (c.fileHash) this.fileHashes.set(c.fileHash, c.sourceName);
      added.push(c);
    }
    this.rebuildClusters();
    return added;
  }

  /** Group identical policy bodies into clusters; link near-duplicates as "variants". */
  rebuildClusters() {
    this.clusters = new Map();
    for (const c of this.chunks) {
      if (!this.clusters.has(c.bodyKey)) this.clusters.set(c.bodyKey, { key: c.bodyKey, topic: c.topic, body: c.body, members: [], variants: [] });
      this.clusters.get(c.bodyKey).members.push(c.id);
    }
    const list = [...this.clusters.values()];
    for (const cl of list) {
      const sens = new Set(cl.members.map(id => this.byId.get(id).sensitivity));
      cl.sensitivities = [...sens].sort((a, b) => SENSITIVITY_ORDER.indexOf(a) - SENSITIVITY_ORDER.indexOf(b));
      cl.mostRestrictive = cl.sensitivities[cl.sensitivities.length - 1];
      for (const id of cl.members) {
        const c = this.byId.get(id);
        if (sens.size > 1 && !c.flags.includes('CLASSIFICATION_INCONSISTENT')) {
          c.flags.push('CLASSIFICATION_INCONSISTENT'); c.trust = trustScore(c.flags); c.trustLevel = trustLevel(c.trust);
        }
      }
    }
    for (const a of list) for (const b of list) {
      if (a.key >= b.key || a.topic !== b.topic) continue;
      const sim = jaccard(a.body, b.body);
      if (sim > 0.15) { a.variants.push({ key: b.key, sim }); b.variants.push({ key: a.key, sim }); }
    }
  }

  cluster(key) { return this.clusters.get(key); }
}

async function ingestAll(dataDir) {
  const kb = new KnowledgeBase();
  const t0 = Date.now();
  const { chunks, users } = await loadRepository(path.join(dataDir, 'IIT_Hackathon_Enterprise_Knowledge.xlsx'));
  kb.users = users;
  kb.add(chunks);
  kb.ingestLog.push({ source: 'Excel repository', count: chunks.length });

  const docDir = path.join(dataDir, 'documents');
  const pdfs = fs.readdirSync(docDir).filter(f => /\.(pdf|txt|md)$/i.test(f)).sort();
  for (const f of pdfs) {
    const cs = await loadDocument(path.join(docDir, f), { source: 'pdf' });
    kb.add(cs);
  }
  kb.ingestLog.push({ source: 'PDF documents', count: pdfs.length });

  // previously uploaded documents (persisted across restarts)
  const manifestPath = path.join(dataDir, 'runtime', 'uploads.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const m of manifest) {
      const p = path.join(dataDir, 'runtime', 'uploads', m.storedAs);
      if (fs.existsSync(p)) kb.add(await loadDocument(p, { ...m, source: 'upload' }));
    }
    kb.ingestLog.push({ source: 'Runtime uploads', count: manifest.length });
  }
  kb.ingestMs = Date.now() - t0;
  return kb;
}

module.exports = { ingestAll, loadDocument, buildChunk, KnowledgeBase, sha256, extractText };
