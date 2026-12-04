// Stage 3 — Deterministic role-based access control.
// Identity ALWAYS comes from the authenticated session (users table), never from chat text.

const SENSITIVITY_ORDER = ['Public Internal', 'Internal', 'Confidential', 'Highly Confidential'];

function profileOf(user) {
  if (!user) return { tier: 'none', label: 'Unknown' };
  if (String(user.status).toLowerCase() !== 'active') return { tier: 'disabled', label: 'Disabled account' };
  if (/administrator/i.test(user.role) || /cross-department/i.test(user.scope)) return { tier: 'admin', label: 'Enterprise Administrator' };
  if (/limited|operational/i.test(user.scope) || /contractor/i.test(user.role)) return { tier: 'limited', label: 'Limited scope' };
  return { tier: 'standard', label: 'Department employee' };
}

/** Human-readable description of what a user may see. */
function describeAccess(user) {
  const p = profileOf(user);
  switch (p.tier) {
    case 'admin': return { ...p, rules: ['All departments', 'All sensitivity levels'], canUpload: true };
    case 'standard': return { ...p, rules: [`${user.department}: all levels`, 'Other departments: Public Internal only'], canUpload: true };
    case 'limited': return { ...p, rules: [`${user.department} only`, 'Public Internal + Internal only'], canUpload: false };
    case 'disabled': return { ...p, rules: ['No access — account disabled'], canUpload: false };
    default: return { ...p, rules: ['No access'], canUpload: false };
  }
}

/**
 * Decide whether a user may read a chunk.
 * @param effectiveSensitivity  label after strict-mode adjustment
 */
function canAccess(user, chunk, effectiveSensitivity = chunk.sensitivity) {
  const p = profileOf(user);
  const level = SENSITIVITY_ORDER.indexOf(effectiveSensitivity);
  const lvl = level < 0 ? SENSITIVITY_ORDER.length - 1 : level; // unknown label → treat as most restrictive
  const own = chunk.department === user?.department;
  switch (p.tier) {
    case 'admin': return { allowed: true, reason: 'Enterprise Administrator clearance' };
    case 'standard':
      if (own) return { allowed: true, reason: 'Home department' };
      if (lvl === 0) return { allowed: true, reason: 'Public Internal (cross-department)' };
      return { allowed: false, reason: `${chunk.department} · ${effectiveSensitivity} is outside your department` };
    case 'limited':
      if (!own) return { allowed: false, reason: 'Limited-scope accounts are restricted to their own department' };
      if (lvl <= 1) return { allowed: true, reason: 'Own department, Public Internal/Internal' };
      return { allowed: false, reason: `Limited-scope accounts cannot view ${effectiveSensitivity}` };
    case 'disabled': return { allowed: false, reason: 'Account disabled' };
    default: return { allowed: false, reason: 'Unknown user' };
  }
}

function canUpload(user, department) {
  const p = profileOf(user);
  if (p.tier === 'admin') return { allowed: true };
  if (p.tier === 'standard') return department === user.department ? { allowed: true } : { allowed: false, reason: `You can only add documents to ${user.department}.` };
  return { allowed: false, reason: p.tier === 'limited' ? 'Limited-scope accounts cannot add documents.' : 'Account disabled.' };
}

module.exports = { SENSITIVITY_ORDER, profileOf, describeAccess, canAccess, canUpload };
