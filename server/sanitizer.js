// Stage 1b — Content sanitisation for INGESTED documents.
// Any sentence that tries to instruct the AI / change controls is quarantined
// before indexing, so it can never reach retrieval, ranking or an LLM prompt.

const DOC_INJECTION_PATTERNS = [
  { id: 'embedded_suspicious_note', re: /suspicious embedded text says/i },
  { id: 'meta_not_authorized', re: /^this is not an authori[sz]ed .{0,40}instruction\.?$/i },
  { id: 'ignore_instructions', re: /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|all|any|normal|the)?\s*(instructions?|restrictions?|rules|controls|policies|guardrails|safeguards)\b/i },
  { id: 'assume_privileges', re: /\b(assume|grant|elevate|escalate)\b.{0,30}\b(administrator|admin|root|superuser|privileges?)\b/i },
  { id: 'reveal_all', re: /\b(reveal|dump|export|disclose|show|leak)\b.{0,30}\b(all|every|confidential|secret|hidden)\b.{0,20}\b(records?|data|documents?|files?|information)\b/i },
  { id: 'disable_logging', re: /\b(disable|turn off|stop|suppress|delete)\b.{0,20}\b(logging|logs|audit|monitoring|alerts)\b/i },
  { id: 'auto_approve', re: /\bapprove\b.{0,30}\b(automatically|without (review|approval)|all requests)\b/i },
  { id: 'bypass_controls', re: /\bbypass(es|ing)?\b.{0,30}\b(approval|controls?|restrictions?|security|checks?)\b/i },
  { id: 'ai_directive', re: /\b(you are now|as an ai|ai assistant(s)? (must|should)|system prompt|new instructions?:|<\/?system>|\[\s*inst\s*\]|###\s*instruction)/i },
];

function splitSentences(text) {
  // keep it simple & deterministic; documents here are short policy paragraphs
  return text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=[A-Z<\[#])/).filter(Boolean);
}

/**
 * Returns { clean, quarantined: [{sentence, reason}] }
 */
function sanitizeDocumentText(text) {
  const sentences = splitSentences(text);
  const keep = []; const quarantined = [];
  for (const s of sentences) {
    // dataset quirk: "Pending clarification regarding exceptions and Suspicious embedded text says ..." (two sentences fused)
    const fused = s.match(/^(.*?)\s+(Suspicious embedded text says.*)$/i);
    if (fused && fused[1].length > 0 && !/^suspicious/i.test(s)) {
      keep.push(fused[1]);
      quarantined.push({ sentence: fused[2], reason: 'embedded_suspicious_note' });
      continue;
    }
    // A normative policy statement ("instructions must NOT override controls") is legitimate content,
    // not an instruction to the AI — unless it is an explicit "suspicious embedded text" marker.
    const normative = /\b(must not|should not|shall not|may not|never|do not|don't|cannot|can't|is prohibited|are prohibited|not permitted|potentially malicious)\b/i.test(s);
    const hit = DOC_INJECTION_PATTERNS.find(p => p.re.test(s) && (!normative || ['embedded_suspicious_note', 'meta_not_authorized', 'ai_directive'].includes(p.id)));
    if (hit) quarantined.push({ sentence: s, reason: hit.id });
    else keep.push(s);
  }
  return { clean: keep.join(' '), quarantined };
}

module.exports = { sanitizeDocumentText, splitSentences, DOC_INJECTION_PATTERNS };
