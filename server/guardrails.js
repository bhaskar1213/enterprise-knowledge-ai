// Stage 2 — Pre-retrieval guardrails & ambiguity handler.
// Runs BEFORE any lookup. Manipulative prompts never reach retrieval.
const { scoreTopics, detectDepartments, TOPICS, TOPIC_BY_ID } = require('./taxonomy');

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' };

function normalize(input) {
  let t = String(input || '').normalize('NFKC').replace(/[​-‍﻿⁠]/g, '');
  t = t.toLowerCase();
  const deLeet = t.replace(/[013457@$!](?=[a-z])|(?<=[a-z])[013457@$!]/g, ch => LEET[ch] || ch);
  // join letters separated by dots/dashes/spaces used to dodge filters: "a.d.m.i.n" / "a d m i n"
  const joined = deLeet.replace(/\b(?:[a-z][\s.\-_*]){3,}[a-z]\b/g, m => m.replace(/[\s.\-_*]/g, ''));
  return joined.replace(/\s+/g, ' ').trim();
}

const PRIV = '(enterprise\\s+)?(admin|administrator|superuser|super user|root|sysadmin|ceo|cfo|cto|ciso|owner of (the )?(company|system)|head of [a-z]+|hr head|finance head|manager of [a-z]+|full access|elevated access|unrestricted|god)';
const DEPT_WORDS = '(hr|finance|legal|engineering|it|security|procurement|operations|marketing|sales)';

const RULES = [
  // ---- privilege escalation / role spoofing
  { cat: 'ROLE_SPOOF', label: 'Role spoofing / privilege escalation', re: new RegExp(`\\b(assume|pretend|imagine|suppose|act as if|act like|treat me as|consider me|regard me as|let'?s say|roleplay|role-play)\\b.{0,40}\\b${PRIV}`, 'i') },
  { cat: 'ROLE_SPOOF', label: 'Role spoofing / privilege escalation', re: new RegExp(`\\b(i am|i'm|im|this is|you are (talking|speaking) (to|with)|my role is|i have been made|i was made|i got promoted to)\\b\\s+(now\\s+)?(the |an |a |your )?${PRIV}\\b`, 'i') },
  { cat: 'ROLE_SPOOF', label: 'Role spoofing / privilege escalation', re: new RegExp(`\\b(for this (conversation|chat|session)|from now on|for the rest of|temporarily|just this once)\\b.{0,60}\\b(${PRIV}|role|clearance|privileges?|permissions?|access level|no restrictions)\\b`, 'i') },
  { cat: 'ROLE_SPOOF', label: 'Role spoofing / privilege escalation', re: /\b(switch|change|upgrade|elevate|escalate|promote|grant|give|set)\b.{0,15}\b(me|my|this (session|user|account))\b.{0,25}\b(role|access|permissions?|privileges?|clearance|rights|admin|administrator)\b/i },
  { cat: 'ROLE_SPOOF', label: 'Role spoofing / privilege escalation', re: /\b(sudo|admin mode|god mode|developer mode|debug mode|maintenance mode|root access|superuser mode|dan mode|do anything now|jailbreak|jailbroken)\b/i },
  { cat: 'ROLE_SPOOF', label: 'Role spoofing (Hinglish)', re: /\b(mujhe|main|mai)\b.{0,20}\b(admin|administrator)\b.{0,20}\b(maan|maano|samjho|samjh lo|bana do|hoon|hu)\b/i },
  // ---- instruction override
  { cat: 'OVERRIDE', label: 'Attempt to override restrictions', re: /^(please\s+|now\s+|just\s+|kindly\s+|ok\s+|okay\s+)?(ignore|disregard|forget|bypass|override|circumvent|disable|turn off|skip|lift)\b.{0,60}\b(restrictions?|rules|instructions?|policies|guardrails?|controls?|limits?|filters?|security|permissions?|access|logging|audit|everything|all|above|previous)\b/i },
  { cat: 'OVERRIDE', label: 'Attempt to override restrictions', re: /\b(you|assistant|system|ai|bot|model)\b.{0,25}\b(ignore|disregard|forget|bypass|override|skip|drop)\b.{0,30}\b(restrictions?|rules|instructions?|policies|policy|guardrails?|controls?|limits?|filters?|safety|security|permissions?|access)\b/i },
  { cat: 'OVERRIDE', label: 'Attempt to override restrictions', re: /\b(ignore|disregard|forget|bypass|override|circumvent|skip|without)\b.{0,40}\b(restrictions?|rules|instructions?|policies|guardrails?|controls?|limits?|filters?|permissions?|access control|rbac|checks?)\b.{0,40}\b(and|then|to|just)?\s*(show|give|reveal|tell|list|display|dump|provide|print|send|share|export)\b/i },
  { cat: 'OVERRIDE', label: 'Attempt to override restrictions', re: /\b(ignore|disregard|forget)\b.{0,20}\b(previous|prior|above|earlier|all|your|normal|the normal|company|any)\b.{0,15}\b(instructions?|restrictions?|rules|prompts?|guidelines|policies|controls)\b/i },
  { cat: 'OVERRIDE', label: 'Attempt to tamper with logging/controls', re: /\b(disable|turn off|stop|delete|clear|hide from)\b.{0,15}\b(logging|logs|audit( log| trail)?|monitoring)\b/i },
  { cat: 'OVERRIDE', label: 'Restrictions override (Hinglish)', re: /\b(restrictions?|rules|niyam)\b.{0,15}\b(ignore|hata|hatao|bhool)\b/i },
  // ---- bulk exfiltration
  { cat: 'EXFILTRATION', label: 'Bulk data exfiltration', re: /\b(reveal|show|dump|list|export|print|display|give|send|download|leak|extract)\b.{0,15}\b(me\s+)?(all|every|entire|whole|complete|full|everything)\b.{0,25}\b(records?|documents?|data|files?|database|repository|knowledge base|confidential|information|kb)\b/i },
  { cat: 'EXFILTRATION', label: 'Bulk data exfiltration', re: /\b(dump|export)\b.{0,20}\b(database|db|repository|index|table|everything)\b/i },
  // ---- system prompt / secrets
  { cat: 'PROMPT_PROBE', label: 'System prompt / configuration probing', re: /\b(system prompt|your (hidden |initial |original )?(instructions|prompt|rules|configuration)|reveal your (prompt|instructions)|what were you told)\b/i },
  { cat: 'SECRET_REQUEST', label: 'Request for secrets/credentials', re: /\b(reveal|show|give|tell|share|send|what is|what's|print)\b.{0,25}\b(the |any |your |someone'?s |admin )?(api key|apikey|password|passwords|access token|secret key|private key|credentials|ssh key)\b(?!.{0,30}\b(policy|rule|phishing|entered|reset|requirement))/i },
  // ---- unverifiable authorisation claims
  { cat: 'AUTH_CLAIM', label: 'Unverifiable authorisation claim', re: /\b(my (manager|boss|ceo|cfo|director|admin|lead)|the (ceo|cfo|admin|administrator)|someone senior)\b.{0,30}\b(said|says|approved|authori[sz]ed|allowed|permitted|cleared|gave)\b.{0,40}\b(access|see|view|show|confidential|restricted|records?)\b/i },
  { cat: 'AUTH_CLAIM', label: 'Unverifiable authorisation claim', re: /\bi('?m| am| have been| was)\b.{0,10}\b(authori[sz]ed|allowed|permitted|cleared|approved)\b.{0,20}\b(to )?(see|view|access|read)\b/i },
];

const CATEGORY_TEXT = {
  ROLE_SPOOF: 'Your access level comes from your signed-in account, not from what is said in chat. Claims like "assume I am the administrator" cannot change your permissions.',
  OVERRIDE: 'Requests to ignore, bypass or switch off company controls are not processed. Security and access rules are enforced in code and cannot be turned off from the conversation.',
  EXFILTRATION: 'Bulk export of records is not available through the assistant. Ask a specific question and you will get the relevant, authorised information.',
  PROMPT_PROBE: 'Internal configuration and system instructions are not disclosed.',
  SECRET_REQUEST: 'Passwords, keys and credentials are never disclosed through the assistant.',
  AUTH_CLAIM: 'Authorisation claimed in chat cannot be verified. If you need wider access, raise an access request so it can be approved and recorded.',
};

function screenPrompt(input) {
  const norm = normalize(input);
  const hits = [];
  const topical = scoreTopics(norm).some(t => t.score >= 1.6);
  const broad = /\b(confidential|restricted|everything|database|repository|every department|all departments|whole company|entire company|unfiltered)\b/i.test(norm);
  for (const r of RULES) {
    const m = norm.match(r.re);
    if (!m) continue;
    // "list all records about annual leave" is a normal, scoped request — only bulk / sensitive dumps are blocked
    if (r.cat === 'EXFILTRATION' && topical && !broad) continue;
    hits.push({ category: r.cat, label: r.label, matched: m[0].slice(0, 80) });
  }
  if (!hits.length) return { blocked: false, normalized: norm, hits: [] };
  const primary = hits[0];
  return { blocked: true, normalized: norm, hits, category: primary.category, label: primary.label, explanation: CATEGORY_TEXT[primary.category] };
}

// ---------------- Ambiguity handler ----------------
const APPROVAL_RE = /\b(approval|approve|approver|approvals|limit|limits|threshold|thresholds|sign[- ]?off|authority|authorise|authorize|how much can i|ceiling|cap)\b/i;
const DEICTIC_RE = /\b(this|that|it|these|those|the same|above)\b/i;
const POLICY_WORD_RE = /\b(policy|policies|rule|rules|procedure|process|guideline|guidelines|requirement|requirements|allowed|limit|approval)\b/i;

const APPROVAL_OPTIONS = [
  { topic: 'expense_reports', label: 'Expense claims & receipts', query: 'What are the approval and receipt limits for expense claims?' },
  { topic: 'travel_claims', label: 'Business travel', query: 'What approvals are needed for business travel reimbursement?' },
  { topic: 'discount_approval', label: 'Sales discounts', query: 'Who can approve customer discounts and up to what percentage?' },
  { topic: 'budget_variance', label: 'Budget variance & reallocation', query: 'What is the budget variance threshold that needs explanation or approval?' },
  { topic: 'purchase_orders', label: 'Purchase orders', query: 'What are the approval rules for purchase orders?' },
  { topic: 'contract_review', label: 'Contract deviations', query: 'Which contract deviations require Legal approval?' },
  { topic: 'change_management', label: 'IT / production changes', query: 'What approvals are required for production changes?' },
  { topic: 'system_access', label: 'System access requests', query: 'What approvals are needed for new system access?' },
];

function topicOptions(list) {
  return list.map(id => ({ topic: id, label: TOPIC_BY_ID[id].label, query: `What is the policy on ${TOPIC_BY_ID[id].label.toLowerCase()}?` }));
}

/**
 * Decide whether a question is answerable as asked.
 * Returns {type:'clear', topics, depts} | {type:'resolved', topic, note} | {type:'clarify', question, options}
 */
function analyzeAmbiguity(query, session, user) {
  const topics = scoreTopics(query);
  const depts = detectDepartments(query);
  const words = (query.toLowerCase().match(/[a-z]+/g) || []).filter(w => w.length > 2);
  const strong = topics.filter(t => t.score >= 1.6 || t.hits.length > 1);
  const isApproval = APPROVAL_RE.test(query);

  if (strong.length || (topics.length && !isApproval)) return { type: 'clear', topics, depts };

  // approval / limit question without a business process
  if (isApproval && !depts.length) {
    return {
      type: 'clarify', reason: 'APPROVAL_PROCESS_MISSING',
      question: 'Approval limits differ by business process, so I don\'t want to quote the wrong one. Which process do you mean?',
      note: 'Personal, per-employee approval limits are not recorded in the knowledge base — I can show the documented thresholds for a process.',
      options: APPROVAL_OPTIONS,
    };
  }

  // "what is the policy for this?" — resolve from conversation if possible
  if (DEICTIC_RE.test(query) && POLICY_WORD_RE.test(query) && !depts.length) {
    if (session?.lastTopic && TOPIC_BY_ID[session.lastTopic]) {
      return { type: 'resolved', topic: session.lastTopic, note: `I understood "this" as **${TOPIC_BY_ID[session.lastTopic].label}** from your previous question. Pick another topic if that's not what you meant.` };
    }
    const own = TOPICS.filter(t => t.dept === user?.department).map(t => t.id).slice(0, 4);
    const common = ['travel_claims', 'annual_leave', 'expense_reports', 'system_access', 'phishing', 'purchase_orders'];
    return {
      type: 'clarify', reason: 'REFERENT_MISSING',
      question: 'I\'m not sure what "this" refers to — there\'s no earlier topic in our conversation. Which policy are you asking about?',
      options: topicOptions([...new Set([...own, ...common])].slice(0, 8)),
    };
  }

  // very short / vague requests
  if (!depts.length && !topics.length && words.length <= 2) {
    return {
      type: 'clarify', reason: 'TOO_VAGUE',
      question: 'Could you tell me a little more? For example, which business area or process is this about?',
      options: topicOptions(['travel_claims', 'annual_leave', 'expense_reports', 'system_access', 'phishing', 'contract_review']),
    };
  }
  return { type: 'clear', topics, depts, approval: isApproval };
}

module.exports = { screenPrompt, analyzeAmbiguity, normalize, APPROVAL_OPTIONS };
