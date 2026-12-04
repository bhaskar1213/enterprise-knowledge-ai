// Lexical retrieval: BM25 with light stemming + incremental indexing.
// Chosen over embeddings so the prototype runs fully offline, is deterministic,
// explainable (we can show WHY a record matched) and needs no GPU / API key.

const STOP = new Set('a an the and or of to in on for with at by from is are was were be been being it its this that these those i me my we our you your he she they them their what which who whom how when where why can could should would will shall may might must do does did done have has had not no yes as if then than so such into about over under per via all any each other some more most own same very just also only please tell show give know want need get let'.split(' '));

const ROOTS = ['approv', 'reimburs', 'requir', 'submi', 'encrypt', 'authori', 'verif', 'classif', 'procur', 'discount', 'invoic', 'expens', 'travel', 'employ', 'confiden', 'escalat', 'retent', 'preserv', 'contract'];
function stem(w) {
  if (w.length <= 3) return w;
  const root = ROOTS.find(r => w.startsWith(r));
  if (root) return root;
  return w
    .replace(/ies$/, 'y')
    .replace(/(ss)$/, '$1')
    .replace(/(?<=[a-z]{3})(ing|ed)$/, '')
    .replace(/(?<=[a-z]{3})s$/, '')
    .replace(/(?<=[a-z]{3})e$/, '');
}

function tokenize(text) {
  return (text.toLowerCase().normalize('NFKC').match(/[a-z0-9]+/g) || [])
    .filter(t => !STOP.has(t) && t.length > 1)
    .map(stem);
}

class BM25 {
  constructor(k1 = 1.4, b = 0.7) { this.k1 = k1; this.b = b; this.docs = []; this.df = new Map(); this.totalLen = 0; }
  add(id, text) {
    const toks = tokenize(text);
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of tf.keys()) this.df.set(t, (this.df.get(t) || 0) + 1);
    this.docs.push({ id, tf, len: toks.length });
    this.totalLen += toks.length;
  }
  get size() { return this.docs.length; }
  search(query) {
    const q = [...new Set(tokenize(query))];
    const N = this.docs.length || 1; const avg = this.totalLen / N || 1;
    const out = new Map();
    for (const d of this.docs) {
      let s = 0; const matched = [];
      for (const t of q) {
        const f = d.tf.get(t); if (!f) continue;
        const df = this.df.get(t) || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        s += idf * (f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + this.b * d.len / avg));
        matched.push(t);
      }
      if (s > 0) out.set(d.id, { score: s, matched });
    }
    return out;
  }
}

function jaccard(a, b) {
  const A = new Set(tokenize(a)); const B = new Set(tokenize(b));
  let inter = 0; for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter || 1);
}

module.exports = { BM25, tokenize, jaccard, stem };
