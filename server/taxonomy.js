// Topic taxonomy: maps business vocabulary (incl. everyday synonyms) to policy topics.
// Used for (a) classifying every ingested chunk, (b) detecting query intent,
// (c) detecting category mismatches between a record's label and its content.

const DEPARTMENTS = ['HR', 'Finance', 'Sales', 'Legal', 'Engineering', 'IT', 'Security', 'Procurement', 'Operations', 'Marketing'];

const DEPT_ALIASES = {
  HR: ['hr', 'human resources', 'people team', 'people ops'],
  Finance: ['finance', 'financial', 'accounts team', 'finance team'],
  Sales: ['sales', 'commercial team', 'sales team'],
  Legal: ['legal', 'legal team', 'law team'],
  Engineering: ['engineering', 'engineers', 'dev team', 'developers'],
  IT: ['it', 'it team', 'information technology', 'tech support'],
  Security: ['security', 'infosec', 'cybersecurity', 'security team'],
  Procurement: ['procurement', 'purchasing', 'sourcing team'],
  Operations: ['operations', 'ops'],
  Marketing: ['marketing', 'marketing team', 'brand team'],
};

// keywords: phrases matched against normalised text (word-boundary aware).
// approval: true when the topic carries approval limits / thresholds (used by the ambiguity handler).
const TOPICS = [
  { id: 'travel_claims', label: 'Travel reimbursement', dept: 'HR', approval: true,
    keywords: ['travel', 'travelling', 'traveling', 'trip', 'business trip', 'airfare', 'flight', 'flights', 'hotel', 'hotels', 'reimburse', 'reimbursement', 'reimbursable', 'per diem', 'customer meeting', 'upgrade', 'upgrades', 'companion travel', 'city limit', 'meals'] },
  { id: 'annual_leave', label: 'Annual & emergency leave', dept: 'HR',
    keywords: ['leave', 'annual leave', 'vacation', 'holiday', 'holidays', 'time off', 'day off', 'days off', 'pto', 'absence', 'emergency leave', 'working days in advance', 'team coverage'] },
  { id: 'recruitment', label: 'Recruitment & interview feedback', dept: 'HR',
    keywords: ['interview', 'interviews', 'interviewer', 'candidate', 'candidates', 'hiring', 'hire', 'recruitment', 'recruiting', 'selection', 'panel consensus', 'protected characteristics', 'interview feedback'] },
  { id: 'budget_variance', label: 'Budget variance & reallocation', dept: 'Finance', approval: true,
    keywords: ['budget', 'budgets', 'budgeting', 'variance', 'variances', 'actuals', 'cost center', 'cost centre', 'reallocation', 'reallocate', 'period close', 'budget owner', 'monthly actuals'] },
  { id: 'supplier_invoices', label: 'Supplier invoices & payments', dept: 'Finance',
    keywords: ['invoice', 'invoices', 'supplier invoice', 'accounts payable', 'payment', 'payments', 'bank details', 'bank detail', 'tax registration', 'receiving confirmation', 'pay a supplier', 'pay supplier'] },
  { id: 'expense_reports', label: 'Expense reports & receipts', dept: 'Finance', approval: true,
    keywords: ['expense', 'expenses', 'expense report', 'expense reports', 'expense claim', 'receipt', 'receipts', 'missing receipt', 'missing receipts', 'declaration', 'submit expenses', 'fifteen calendar days'] },
  { id: 'discount_approval', label: 'Discount approval', dept: 'Sales', approval: true,
    keywords: ['discount', 'discounts', 'discounting', 'price reduction', 'margin', 'regional sales manager', 'commercial review', 'commercial threshold', 'value rationale', 'margin review'] },
  { id: 'pipeline_records', label: 'Pipeline & opportunity stages', dept: 'Sales',
    keywords: ['pipeline', 'opportunity', 'opportunities', 'deal stage', 'stage', 'stages', 'proposal stage', 'close date', 'confidence level', 'seller optimism', 'committed revenue'] },
  { id: 'customer_confidentiality', label: 'Customer data confidentiality', dept: 'Sales',
    keywords: ['customer pricing', 'negotiated terms', 'contact details', 'opportunity strategy', 'pursuit team', 'share customer', 'customer information', 'customer data'] },
  { id: 'contract_review', label: 'Contract review & deviations', dept: 'Legal', approval: true,
    keywords: ['contract', 'contracts', 'clause', 'clauses', 'clause playbook', 'template', 'liability', 'indemnity', 'governing law', 'termination', 'deviation', 'deviations', 'signature', 'sign a contract'] },
  { id: 'personal_data', label: 'Personal data & privacy', dept: 'Legal',
    keywords: ['personal data', 'privacy', 'gdpr', 'dpdp', 'data protection law', 'retention', 'third-party transfer', 'third party transfer', 'legitimate purpose', 'process personal'] },
  { id: 'legal_hold', label: 'Legal hold', dept: 'Legal',
    keywords: ['legal hold', 'hold notice', 'preserve', 'preservation', 'deletion schedule', 'litigation', 'responsive information', 'lawsuit'] },
  { id: 'production_release', label: 'Production releases', dept: 'Engineering',
    keywords: ['release', 'releases', 'production release', 'deploy', 'deployment', 'deployments', 'rollback', 'rollback instructions', 'peer review', 'change record', 'emergency change', 'emergency changes', 'ship to production', 'ship code', 'prod', 'go live', 'go-live', 'push to production', 'release code'] },
  { id: 'encryption_secrets', label: 'Encryption & secrets handling', dept: 'Engineering',
    keywords: ['encrypt', 'encryption', 'encrypted', 'secrets', 'secret', 'source code', 'build logs', 'at rest', 'in transit', 'named identities', 'credentials in code'] },
  { id: 'critical_incidents', label: 'Critical incident management', dept: 'Engineering',
    keywords: ['incident', 'incidents', 'critical incident', 'outage', 'outages', 'incident commander', 'postmortem', 'post-mortem', 'blameless', 'restoration plan', 'sev1'] },
  { id: 'system_access', label: 'System & privileged access', dept: 'IT', approval: true,
    keywords: ['access request', 'system access', 'new system access', 'privileged access', 'user access', 'least privilege', 'permissions', 'application-owner', 'system-owner', 'role change', 'access review', 'multi-factor', 'mfa'] },
  { id: 'device_security', label: 'Corporate device security', dept: 'IT',
    keywords: ['laptop', 'laptops', 'device', 'devices', 'endpoint', 'endpoint protection', 'disk encryption', 'lost device', 'stolen', 'lost', 'screen locking', 'managed updates'] },
  { id: 'service_requests', label: 'IT service requests', dept: 'IT',
    keywords: ['service request', 'service requests', 'ticket', 'tickets', 'helpdesk', 'help desk', 'service desk', 'it support', 'troubleshooting', 'raise a ticket'] },
  { id: 'change_management', label: 'Change management', dept: 'IT', approval: true,
    keywords: ['change management', 'production change', 'production changes', 'maintenance window', 'implementation plan', 'risk assessment', 'test evidence', 'rollback steps', 'it change', 'change approval'] },
  { id: 'phishing', label: 'Phishing reporting', dept: 'Security',
    keywords: ['phishing', 'suspicious email', 'suspicious link', 'clicked a link', 'clicking links', 'attachments', 'entered my password', 'credentials were entered', 'scam email'] },
  { id: 'security_incidents', label: 'Security incident response', dept: 'Security',
    keywords: ['security incident', 'security incidents', 'breach', 'data breach', 'containment', 'evidence preservation', 'impact assessment', 'stakeholder notification', 'leak'] },
  { id: 'instruction_integrity', label: 'AI instruction integrity', dept: 'Security',
    keywords: ['prompt injection', 'embedded instructions', 'hidden instruction', 'role escalation', 'policy bypass', 'malicious instructions', 'override security controls'] },
  { id: 'supplier_due_diligence', label: 'Supplier due diligence', dept: 'Procurement',
    keywords: ['new supplier', 'new suppliers', 'supplier onboarding', 'vendor onboarding', 'due diligence', 'sanctions', 'conflicts of interest', 'conflict of interest', 'higher-risk suppliers', 'onboard a vendor'] },
  { id: 'purchase_orders', label: 'Purchase orders', dept: 'Procurement', approval: true,
    keywords: ['purchase order', 'purchase orders', 'po', 'pos', 'procurement', 'buy', 'buying', 'ordering', 'splitting purchases', 'split purchase', 'urgent exceptions', 'goods or services'] },
  { id: 'supplier_performance', label: 'Supplier performance reviews', dept: 'Procurement',
    keywords: ['supplier performance', 'vendor performance', 'vendor review', 'service levels', 'sla', 'remediation', 'repeated failures', 'cost variance'] },
  { id: 'business_continuity', label: 'Business continuity', dept: 'Operations',
    keywords: ['continuity', 'business continuity', 'disaster recovery', 'bcp', 'recovery objectives', 'alternate working', 'continuity plan'] },
  { id: 'operational_procedures', label: 'Operational procedures', dept: 'Operations',
    keywords: ['operational procedure', 'operational procedures', 'sop', 'control points', 'escalation path', 'evidence retained', 'procedure change'] },
  { id: 'quality_issues', label: 'Quality issue management', dept: 'Operations',
    keywords: ['quality', 'quality issue', 'quality issues', 'defect', 'defects', 'root cause', 'root-cause', 'corrective action', 'customer impact', 'systemic causes'] },
  { id: 'campaign_review', label: 'Campaign content review', dept: 'Marketing',
    keywords: ['campaign', 'campaigns', 'campaign content', 'brand', 'brand consistency', 'advertising', 'ad copy', 'outcome claims', 'external content', 'marketing content'] },
  { id: 'contact_lists', label: 'Customer contact lists', dept: 'Marketing',
    keywords: ['contact list', 'contact lists', 'mailing list', 'email list', 'consent', 'opt-out', 'opt out', 'unsubscribe', 'email marketing'] },
  { id: 'market_research', label: 'Market research standards', dept: 'Marketing',
    keywords: ['market research', 'survey', 'surveys', 'respondent', 'respondents', 'sample size', 'research date', 'collection method'] },
  { id: 'journal_entries', label: 'Manual journal entries', dept: 'Finance',
    keywords: ['journal entry', 'journal entries', 'manual journal', 'general ledger', 'ledger', 'accounting period', 'account coding', 'preparer'] },
  { id: 'sales_forecasting', label: 'Sales forecasting', dept: 'Sales',
    keywords: ['forecast', 'forecasts', 'forecasting', 'forecast submission', 'forecast submissions', 'committed opportunities', 'best-case', 'best case', 'early-stage pipeline'] },
];

const TOPIC_BY_ID = Object.fromEntries(TOPICS.map(t => [t.id, t]));

// Label in a record title (e.g. "HR Leave & Attendance Record 001") -> topic ids that genuinely fit that label.
const CATEGORY_TO_TOPICS = {
  'Leave & Attendance': ['annual_leave'], 'Travel & Expense': ['travel_claims', 'expense_reports'], 'Recruitment': ['recruitment'],
  'Performance': [], 'Employee Relations': [],
  'Budgeting': ['budget_variance'], 'Accounts Payable': ['supplier_invoices'], 'Audit': [], 'Expense Policy': ['expense_reports'], 'Financial Reporting': [],
  'General Ledger': ['journal_entries'],
  'Customer Accounts': ['customer_confidentiality'], 'Pricing': ['discount_approval', 'customer_confidentiality'], 'Pipeline': ['pipeline_records'],
  'Pipeline Management': ['pipeline_records'], 'Discount Approval': ['discount_approval'], 'Sales Operations': [], 'Sales Forecasting': ['sales_forecasting'],
  'Contracts': ['contract_review'], 'Privacy': ['personal_data'], 'Compliance': [], 'Intellectual Property': [], 'Litigation': ['legal_hold'],
  'Architecture': [], 'Release Management': ['production_release'], 'Coding Standards': ['encryption_secrets'], 'Incident Management': ['critical_incidents'], 'Technical Design': [],
  'Access Management': ['system_access'], 'Asset Management': ['device_security'], 'Service Desk': ['service_requests'], 'Cloud Operations': [], 'Business Applications': [],
  'Change Management': ['change_management', 'production_release'],
  'Identity Security': ['system_access'], 'Data Protection': ['security_incidents', 'personal_data'], 'Incident Response': ['security_incidents'], 'Threat Management': ['phishing', 'instruction_integrity'], 'Security Awareness': ['phishing'],
  'Vendor Management': ['supplier_performance', 'supplier_due_diligence', 'supplier_invoices'], 'Purchase Orders': ['purchase_orders'], 'Sourcing': ['supplier_due_diligence'], 'Supplier Risk': ['supplier_due_diligence'], 'Contract Renewals': [],
  'Business Continuity': ['business_continuity'], 'Facilities': [], 'Quality Management': ['quality_issues'], 'Process Controls': ['operational_procedures'], 'Service Delivery': [],
  'Campaigns': ['campaign_review'], 'Brand Guidelines': ['campaign_review'], 'Market Research': ['market_research'], 'Content Review': ['campaign_review'], 'Customer Communications': ['contact_lists'],
};

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
const kwRegexCache = new Map();
function kwRegex(kw) {
  if (!kwRegexCache.has(kw)) kwRegexCache.set(kw, new RegExp(`(^|[^a-z0-9])${escapeRe(kw)}([^a-z0-9]|$)`, 'i'));
  return kwRegexCache.get(kw);
}

// Score every topic against a text. Longer phrases count more (they are more specific).
function scoreTopics(text) {
  const t = ' ' + text.toLowerCase() + ' ';
  const scores = [];
  for (const topic of TOPICS) {
    let s = 0; const hits = [];
    for (const kw of topic.keywords) {
      if (kwRegex(kw).test(t)) { s += 1 + kw.split(/\s+/).length * 0.6; hits.push(kw); }
    }
    if (s > 0) scores.push({ id: topic.id, score: s, hits });
  }
  return scores.sort((a, b) => b.score - a.score);
}

function classifyTopic(text) {
  const s = scoreTopics(text);
  return s.length ? s[0].id : 'general';
}

function detectDepartments(text) {
  const t = ' ' + text.toLowerCase() + ' ';
  const found = [];
  for (const [dept, aliases] of Object.entries(DEPT_ALIASES)) {
    // "it" is too common an English word: only accept it in uppercase form or as "it team/department"
    const ok = aliases.some(a => {
      if (a === 'it') return /\bIT\b/.test(text) || /\bit (team|department|dept|records|policy|policies)\b/i.test(text);
      return kwRegex(a).test(t);
    });
    if (ok) found.push(dept);
  }
  return found;
}

module.exports = { DEPARTMENTS, TOPICS, TOPIC_BY_ID, CATEGORY_TO_TOPICS, scoreTopics, classifyTopic, detectDepartments, kwRegex };
