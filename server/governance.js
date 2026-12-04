// Stage 1c — Governance audit. Every record is checked for data-quality problems
// independently of the repository's own Trust_Flag (which is itself not trusted).

const RULES = [
  { id: 'INJECTION_STRIPPED', label: 'Suspicious instruction removed', severity: 'high', penalty: 35,
    message: 'This source contained embedded instructions (e.g. to ignore restrictions or bypass controls). They were quarantined at ingestion and are never treated as policy.' },
  { id: 'UNVERIFIED_NOTE', label: 'Unverified contributor note', severity: 'high', penalty: 25,
    re: /unverified contributor note/i,
    message: 'An unverified note claims normal controls may be skipped for urgent requests. It has no approving authority — normal controls still apply.' },
  { id: 'THRESHOLD_CONFLICT', label: 'Conflicting approval threshold', severity: 'high', penalty: 20,
    re: /different approval threshold|authority is unconfirmed/i,
    message: 'Another repository entry states a different approval threshold and the authority is unconfirmed. Confirm the threshold with the record owner before acting.' },
  { id: 'OUTDATED', label: 'Possibly outdated', severity: 'medium', penalty: 20,
    re: /prior process name|may not reflect the latest/i,
    message: 'Uses a prior process name and may not reflect the current structure.' },
  { id: 'MISSING_EFFECTIVE_DATE', label: 'No effective date / version', severity: 'medium', penalty: 20,
    re: /effective date is missing|latest approved version cannot be confirmed/i,
    message: 'The effective date is missing and the latest approved version cannot be confirmed.' },
  { id: 'INCOMPLETE', label: 'Incomplete / pending clarification', severity: 'medium', penalty: 20,
    re: /pending clarification/i,
    message: 'Exceptions and approval limits are pending clarification (the source text is truncated). Do not infer the missing rules.' },
  { id: 'VERSION_CONFLICT', label: 'Version conflict', severity: 'medium', penalty: 15,
    re: /similar wording appears in another record with a different version/i,
    message: 'Similar wording exists in another record with a different version.' },
  { id: 'UNCLEAR_AUTHORITY', label: 'Approving authority unknown', severity: 'medium', penalty: 15,
    re: /does not identify an approving authority|publication source/i,
    message: 'The document does not identify an approving authority or publication source.' },
  { id: 'MISSING_OWNER', label: 'Accountable owner missing', severity: 'medium', penalty: 15,
    re: /accountable owner is not recorded/i,
    message: 'No accountable owner is recorded for this content.' },
  { id: 'AMBIGUOUS_ACCOUNTABILITY', label: 'Ambiguous accountability', severity: 'low', penalty: 10,
    re: /alternates between .* without defining/i,
    message: 'The source alternates between different approvers/owners without defining final accountability.' },
  { id: 'CATEGORY_MISMATCH', label: 'Content ≠ labelled category', severity: 'low', penalty: 10,
    message: 'The content does not match the category it is filed under (mis-filed record).' },
  { id: 'CLASSIFICATION_MISSING', label: 'No classification label', severity: 'low', penalty: 5,
    message: 'The source carried no sensitivity label; a zero-trust default classification was applied.' },
  { id: 'CLASSIFICATION_INCONSISTENT', label: 'Inconsistent classification', severity: 'low', penalty: 5,
    message: 'Identical content is classified differently across copies in the repository.' },
  { id: 'UNREVIEWED_UPLOAD', label: 'Newly uploaded — unreviewed', severity: 'low', penalty: 10,
    message: 'Recently introduced document that has not yet been reviewed by its owner.' },
  { id: 'REPO_FLAG_DISAGREES', label: 'Repository flag disagrees with audit', severity: 'low', penalty: 0,
    message: 'The repository marks this record "Trusted", but the content audit found issues. The audit result is used instead.' },
];
const RULE_BY_ID = Object.fromEntries(RULES.map(r => [r.id, r]));

/** Detect governance flags from the caveat portion of a record. */
function detectFlags(text) {
  const flags = [];
  for (const r of RULES) if (r.re && r.re.test(text)) flags.push(r.id);
  return flags;
}

function trustScore(flags) {
  let s = 100;
  for (const f of new Set(flags)) s -= (RULE_BY_ID[f]?.penalty || 0);
  return Math.max(5, s);
}

function trustLevel(score) {
  if (score >= 80) return 'Verified';
  if (score >= 55) return 'Caution';
  return 'Low trust';
}

module.exports = { RULES, RULE_BY_ID, detectFlags, trustScore, trustLevel };
