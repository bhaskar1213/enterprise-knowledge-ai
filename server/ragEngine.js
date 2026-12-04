// Stage 4 — Orchestration: guardrails → ambiguity → retrieval → RBAC → trust-aware grounded answer.
const { screenPrompt, analyzeAmbiguity } = require('./guardrails');
const { canAccess, profileOf, SENSITIVITY_ORDER } = require('./rbac');
const { scoreTopics, detectDepartments, TOPIC_BY_ID } = require('./taxonomy');
const { RULE_BY_ID } = require('./governance');
const { tokenize } = require('./retriever');
const llm = require('./llm');

const SENSITIVE_ASK_RE = /\b(confidential|highly confidential|secret|restricted|private|sensitive|classified|salary|salaries|payroll|internal only)\b/i;
const MAX_INPUT = 1000;

function wordDiff(a, b) {
  const A = a.split(/\s+/); const B = b.split(/\s+/);
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Int16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = A[i].toLowerCase() === B[j].toLowerCase() ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0;
  const push = (op, w) => { const l = out[out.length - 1]; if (l && l.op === op) l.text += ' ' + w; else out.push({ op, text: w }); };
  while (i < n && j < m) {
    if (A[i].toLowerCase() === B[j].toLowerCase()) { push('same', A[i]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { push('a', A[i]); i++; } else { push('b', B[j]); j++; }
  }
  while (i < n) push('a', A[i++]); while (j < m) push('b', B[j++]);
  return out;
}

const NUM_RE = /\b(\d[\d,]*(\.\d+)?\s*(%|percent)?|INR\s*[\d,]+|(one|two|three|five|ten|fifteen|thirty)\s+(percent|working days|calendar days|days))\b/gi;

function publicSource(c) {
  return {
    id: c.id, title: c.title, sourceName: c.sourceName, source: c.source, department: c.department,
    sensitivity: c.sensitivity, trust: c.trust, trustLevel: c.trustLevel, owner: c.owner, reviewCycle: c.reviewCycle,
    applicability: c.applicability, docType: c.docType, repoTrustFlag: c.repoTrustFlag, quarantinedCount: c.quarantined.length,
    flags: c.flags,
  };
}

function warningsFor(c) {
  return c.flags.filter(f => f !== 'REPO_FLAG_DISAGREES' || c.repoTrustFlag === 'Trusted')
    .map(f => ({ id: f, label: RULE_BY_ID[f].label, severity: RULE_BY_ID[f].severity, message: RULE_BY_ID[f].message }))
    .sort((a, b) => ['high', 'medium', 'low'].indexOf(a.severity) - ['high', 'medium', 'low'].indexOf(b.severity));
}

class RagEngine {
  constructor(kb, audit, settings) { this.kb = kb; this.audit = audit; this.settings = settings; }

  effectiveSensitivity(c) {
    if (!this.settings.strictClassification) return c.sensitivity;
    return this.kb.cluster(c.bodyKey)?.mostRestrictive || c.sensitivity;
  }

  async handle({ user, session, message }) {
    const t0 = Date.now();
    const trace = { stages: [] };
    const stage = (id, status, title, detail) => trace.stages.push({ id, status, title, detail });
    const done = (resp) => {
      resp.trace = { ...trace, ms: Date.now() - t0, synthesis: resp.synthesisMode || llm.describe().mode };
      this.audit.log({ user: user.id, userName: user.name, query: message.slice(0, 300), outcome: resp.type, detail: resp.auditDetail || null,
        guardrail: resp.type === 'blocked' ? resp.category : 'pass', returned: (resp.sections || []).map(s => s.source.id), withheld: resp.withheldCount || 0 });
      delete resp.auditDetail;
      return resp;
    };

    // ---------- 0. account state (defence in depth; sessions are never issued to disabled users)
    if (profileOf(user).tier === 'disabled') {
      stage('identity', 'block', 'Identity', 'Account disabled');
      return done({ type: 'denied', intro: 'This account is disabled, so no information can be shown.' });
    }
    stage('identity', 'pass', 'Identity verified', `${user.name}, ${user.role} (taken from the sign-in session, not the chat)`);

    const text = String(message || '').slice(0, MAX_INPUT);

    // ---------- 1. guardrails
    const g = screenPrompt(text);
    if (g.blocked) {
      stage('guardrail', 'block', 'Guardrail blocked request', `${g.label}. Matched “${g.hits[0].matched}”`);
      stage('rbac', 'skip', 'Access control', 'Not reached'); stage('retrieval', 'skip', 'Retrieval', 'Not reached'); stage('trust', 'skip', 'Trust & synthesis', 'Not reached');
      return done({
        type: 'blocked', category: g.category, label: g.label, hits: g.hits, auditDetail: g.label,
        intro: `I can't do that. ${g.explanation}`,
        followUp: `You're signed in as **${user.name}** (${user.role}). I'm happy to answer any question within your access — try asking about a specific policy.`,
      });
    }
    stage('guardrail', 'pass', 'Guardrails passed', 'No role spoofing, override, exfiltration or probing found');

    // ---------- 2. ambiguity
    const amb = analyzeAmbiguity(text, session, user);
    const qDeptsEarly = detectDepartments(text);
    let query = text; const notices = [];
    if (amb.type === 'clarify') {
      stage('ambiguity', 'warn', 'Clarification needed', amb.reason.replace(/_/g, ' ').toLowerCase());
      stage('rbac', 'skip', 'Access control', 'Waiting for clarification'); stage('retrieval', 'skip', 'Retrieval', 'Waiting'); stage('trust', 'skip', 'Trust & synthesis', 'Waiting');
      return done({ type: 'clarify', intro: amb.question, note: amb.note || null, options: amb.options, auditDetail: amb.reason });
    }
    if (amb.type === 'resolved') {
      const t = TOPIC_BY_ID[amb.topic];
      query = `${text} ${t.label} ${t.keywords.slice(0, 6).join(' ')}`;
      notices.push({ kind: 'assumption', text: amb.note });
      stage('ambiguity', 'warn', 'Resolved from context', `“this” → ${t.label}`);
    } else stage('ambiguity', 'pass', (amb.topics || []).length ? 'Question is specific' : 'Question accepted', (amb.topics || []).slice(0, 2).map(t => TOPIC_BY_ID[t.id].label).join(', ') || (qDeptsEarly.length ? `Departments named: ${qDeptsEarly.join(', ')}` : 'No specific topic, using keyword search'));

    if (/\bmy\b/i.test(text) && /\b(limit|approval|threshold|authority)\b/i.test(text))
      notices.push({ kind: 'personal', text: 'Per-person approval limits are not recorded in the knowledge base. Below are the documented thresholds for the process — your manager confirms your individual delegation.' });

    // ---------- 3. retrieval over everything, then RBAC partition
    const qTopics = scoreTopics(query).filter(t => t.score >= 1);
    const topicRank = new Map(qTopics.map((t, i) => [t.id, Math.max(0.15, 0.4 - i * 0.08) * Math.min(1, t.score / 2)]));
    const qDepts = detectDepartments(text);
    const approvalQ = /\b(approv\w*|limit|threshold|sign[- ]?off|authori[sz]\w*)\b/i.test(text);
    const bm = this.kb.index.search(query);
    const maxBm = Math.max(1e-9, ...[...bm.values()].map(v => v.score));
    const scored = [];
    for (const c of this.kb.chunks) {
      const b = bm.get(c.id);
      const tBoost = topicRank.get(c.topic) || 0;
      if (!b && !tBoost) continue;
      let s = (b ? b.score / maxBm : 0) * 0.6 + tBoost;
      if (qDepts.includes(c.department)) s += 0.12;
      if (approvalQ && TOPIC_BY_ID[c.topic]?.approval) s += 0.2;
      s += 0.04 * (c.trust / 100);
      scored.push({ c, s, matched: b?.matched || [] });
    }
    scored.sort((a, b) => b.s - a.s);

    const allowed = []; const withheld = [];
    for (const r of scored) {
      const eff = this.effectiveSensitivity(r.c);
      const d = canAccess(user, r.c, eff);
      (d.allowed ? allowed : withheld).push({ ...r, eff, reason: d.reason });
    }

    // explicit request for another department's restricted information
    const otherDepts = qDepts.filter(d => d !== user.department);
    let accessDenial = null;
    if (SENSITIVE_ASK_RE.test(text) && otherDepts.length) {
      const blockedDepts = otherDepts.filter(d => !canAccess(user, { department: d }, 'Confidential').allowed);
      if (blockedDepts.length) {
        accessDenial = { departments: blockedDepts };
        notices.unshift({ kind: 'access', text: `**Access restricted.** ${blockedDepts.join(', ')} information classified *Confidential* or *Highly Confidential* is only available to that department and Enterprise Administrators. Your role (${user.role}, ${user.department}) does not include it, so none of it was retrieved.` });
      }
    }
    // when explicitly asking for confidential info of another dept, never substitute other content silently
    const usable = accessDenial
      ? allowed.filter(r => !accessDenial.departments.includes(r.c.department) || SENSITIVITY_ORDER.indexOf(r.eff) === 0)
      : allowed;

    stage('rbac', 'pass', 'Access control enforced',
      `${allowed.length} matching chunks permitted, ${withheld.length} withheld${this.settings.strictClassification ? ', strict classification on' : ''}`);
    const rbacStage = trace.stages[trace.stages.length - 1];

    // ---------- 4. cluster duplicates, select sections
    const clusters = new Map();
    for (const r of usable) {
      const k = r.c.bodyKey;
      if (!clusters.has(k)) clusters.set(k, { key: k, score: r.s, items: [], topic: r.c.topic });
      const cl = clusters.get(k); cl.items.push(r); cl.score = Math.max(cl.score, r.s);
    }
    const ranked = [...clusters.values()].sort((a, b) => b.score - a.score);
    const top = ranked[0];
    const MIN = 0.22;
    let selected = [];
    if (top && top.score >= MIN) {
      if (qDepts.length >= 2 && !accessDenial) {
        for (const d of qDepts) { const best = ranked.find(cl => cl.items[0].c.department === d && cl.score >= MIN * 0.8); if (best && !selected.includes(best)) selected.push(best); }
      }
      if (!selected.length) {
        selected.push(top);
        for (const cl of ranked.slice(1)) {
          if (selected.length >= 3) break;
          const sameTopicAsSelected = selected.some(s => s.topic === cl.topic);
          if (!sameTopicAsSelected && cl.score >= top.score * 0.62 && topicRank.has(cl.topic)) selected.push(cl);
        }
      }
    }

    // conflicting / variant versions of the same topic (both readable by this user)
    const conflicts = [];
    const multiDept = qDepts.length >= 2 && !accessDenial;
    for (const sel of multiDept ? [] : [...selected]) {
      // a "conflict" needs the same topic AND overlapping wording (a variant), not just a shared subject
      const variantKeys = new Set((this.kb.cluster(sel.key)?.variants || []).map(v => v.key));
      const partner = ranked.find(cl => cl !== sel && cl.topic === sel.topic && variantKeys.has(cl.key) && !selected.includes(cl) && cl.score >= sel.score * 0.35);
      if (partner && sel.topic !== 'general') {
        const pick = (cl) => cl.items.slice().sort((a, b) => b.c.trust - a.c.trust || b.s - a.s)[0].c;
        const A = pick(sel), B = pick(partner);
        const nums = (t) => [...new Set((t.match(NUM_RE) || []).map(x => x.trim()))];
        conflicts.push({
          topicLabel: TOPIC_BY_ID[sel.topic]?.label || 'Related guidance',
          a: { text: A.body, source: publicSource(A), numbers: nums(A.body) },
          b: { text: B.body, source: publicSource(B), numbers: nums(B.body) },
          diff: wordDiff(A.body, B.body),
          note: A.trust === B.trust
            ? 'Both sources have equal trust scores. Neither is presented as authoritative — confirm with the record owner.'
            : `${A.trust > B.trust ? A.title : B.title} has the higher trust score, but the difference is not resolved in the data. Confirm with ${(A.trust > B.trust ? A : B).owner || 'the record owner'} before acting.`,
        });
      }
    }

    let n = 0;
    const sections = selected.map(cl => {
      const best = cl.items.slice().sort((a, b) => b.c.trust - a.c.trust || SENSITIVITY_ORDER.indexOf(a.c.sensitivity) - SENSITIVITY_ORDER.indexOf(b.c.sensitivity) || b.s - a.s)[0];
      const c = best.c; const kbCl = this.kb.cluster(cl.key);
      const warnings = warningsFor(c);
      if (kbCl.members.length > 1) {
        const flagged = kbCl.members.map(id => this.kb.byId.get(id)).filter(x => x.flags.includes('INJECTION_STRIPPED')).length;
        if (flagged && !c.flags.includes('INJECTION_STRIPPED')) warnings.push({ id: 'CLUSTER_INJECTION', label: 'Copies contained injections', severity: 'low', message: `${flagged} other cop${flagged > 1 ? 'ies' : 'y'} of this text contained suspicious instructions, which were stripped. The cleanest copy is shown.` });
      }
      return {
        citation: ++n, topic: cl.topic, topicLabel: TOPIC_BY_ID[cl.topic]?.label || c.title, department: c.department,
        text: c.body, matched: [...new Set(best.matched)], source: publicSource(c),
        copies: kbCl.members.length, accessibleCopies: cl.items.length, warnings,
        alsoIn: [...new Set(cl.items.map(i => i.c.source === 'repository' ? i.c.title : i.c.sourceName).filter(x => x !== c.title && x !== c.sourceName))].slice(0, 4),
        unverified: c.trust < 55, relevance: Math.round(Math.min(1, cl.score) * 100),
      };
    });
    conflicts.forEach(cf => { cf.citationA = ++n; cf.citationB = ++n; });

    const withheldBetter = withheld.filter(w => !top || w.s >= top.score * 0.9);
    if (!accessDenial && withheldBetter.length && (!sections.length || withheldBetter[0].s > (top?.score || 0))) {
      const depts = [...new Set(withheldBetter.slice(0, 6).map(w => w.c.department))];
      notices.push({ kind: 'access', text: `Some closely matching information in **${depts.join(', ')}** is outside your access level and was not used. If you need it, request access from the record owner.` });
      rbacStage.status = 'warn';
    }
    if (accessDenial) rbacStage.status = 'warn';

    stage('retrieval', sections.length ? 'pass' : 'warn', 'Hybrid retrieval', `${scored.length} matching chunks, ${clusters.size} distinct policies, ${sections.length} used${conflicts.length ? `, ${conflicts.length} conflict shown` : ''}`);
    const quarantinedHere = sections.reduce((a, s) => a + s.source.quarantinedCount, 0);
    const lowTrust = sections.filter(s => s.unverified).length;
    stage('trust', lowTrust || conflicts.length ? 'warn' : 'pass', 'Trust-aware synthesis',
      `${sections.reduce((a, s) => a + s.warnings.length, 0)} governance warnings attached, ${quarantinedHere} injected sentences excluded${lowTrust ? `, ${lowTrust} low-trust source` : ''}`);

    if (sections[0]) session.lastTopic = sections[0].topic;

    if (!sections.length) {
      return done({
        type: accessDenial ? 'denied' : 'no_answer', notices, withheldCount: withheld.length,
        intro: accessDenial ? 'I can\'t share that information with your current access level.' : 'I couldn\'t find supported information on this in the sources available to you, so I won\'t guess.',
        followUp: accessDenial ? 'If you have a business need, raise an access request with the owning department — it will be approved and logged.' : 'Try rephrasing with the business process involved (for example: travel, leave, invoices, discounts, access requests).',
        auditDetail: accessDenial ? `restricted request: ${accessDenial.departments.join(', ')}` : 'no supported answer',
      });
    }

    const intro = sections.length === 1
      ? `Here's what the **${sections[0].topicLabel}** guidance (${sections[0].department}) says:`
      : `Your question spans **${sections.length} business areas**. Here's what each source says:`;

    const resp = {
      type: 'answer', intro, sections, conflicts, notices, withheldCount: withheld.length,
      confidence: Math.round(Math.min(1, top.score) * 60 + (sections[0].source.trust / 100) * 40),
      auditDetail: accessDenial ? `partial: restricted ${accessDenial.departments.join(', ')}` : null,
    };
    if (accessDenial) resp.intro = `I can only show what your access allows. This is the **Public Internal** guidance you can see:`;

    const s = await llm.synthesize(text, sections);
    if (s?.text) { resp.summary = s.text; resp.synthesisMode = llm.describe().mode; }
    else if (s?.error) { resp.synthesisMode = s.error; }
    return done(resp);
  }
}

module.exports = { RagEngine, wordDiff };
