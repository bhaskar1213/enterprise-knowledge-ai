# Aegis: architecture and design decisions

Aegis is a zero-trust Retrieval-Augmented assistant. It follows the 4-stage pipeline from the
*Panel Presentation Summary*. Its core rule is that **security, access control and injection
sanitisation are enforced deterministically in code before any text can reach an answer**. A
system prompt is never relied on for this.

```
                 ┌──────────────────────────── server (Node.js / Express) ────────────────────────────┐
 Browser UI      │                                                                                     │
 (vanilla JS) ──►│  Session ─► [2] Guardrails ─► Ambiguity ─► Retrieval ─► [3] RBAC ─► [4] Trust-aware │
  badge sign-in  │  (users      (role spoof,     handler      (BM25 +       (users      synthesis       │
  chat + inspector│   table)     override,        (clarify /   topic        table      (dedupe, cite,  │
                 │               exfiltration)    resolve)     intent)       rules)     warn, conflicts)│
                 │                                                     ▲                               │
                 │   [1] Ingestion: Excel + PDFs + uploads ─► sanitise ─► governance audit ─► index    │
                 │                                                                                     │
                 │   Audit log (JSONL)   ·   optional LLM (receives only authorised, sanitised text)    │
                 └─────────────────────────────────────────────────────────────────────────────────────┘
```

## Key decisions

| # | Decision | Why |
|---|----------|-----|
| D1 | **One Node.js app** (Express API + static UI with no build step) | You asked for Node. One runtime means `npm install && npm start` is the whole setup. There is no Python, database server or GPU to install. |
| D2 | **Mirror the panel's 4-stage pipeline** as `ingest.js → guardrails.js → rbac.js → ragEngine.js` | It is the approach the panel brief recommends. Each stage can be tested on its own. |
| D3 | **Security happens in code, before retrieval and generation** | A prompt instruction can be talked around, but a `canAccess()` check cannot. Text a user may not see is never put into a response or an LLM prompt. |
| D4 | **Identity comes only from the session** (bound to the `users` sheet) | Saying "assume I am the administrator" in chat cannot change anything. Disabled accounts get no session at all. |
| D5 | **Sanitise at ingestion** and quarantine injected sentences | Poisoned text is removed before indexing, so it cannot be retrieved, ranked or summarised. Quarantined text stays visible to administrators for auditing. |
| D6 | **Audit the repository's own Trust_Flag instead of believing it** | The brief says the Excel file "may not always be reliable". 45 rows marked *Trusted* contain caveats such as an unverified bypass note or a missing owner. |
| D7 | **Offline, grounded answers by default** (BM25 + topic intent + extractive answers) | They are deterministic, explainable, fast (about 10 ms) and need no API key. Every sentence shown is quoted from a source with a citation, so nothing is invented. |
| D8 | **Optional LLM layer** (Gemini or any OpenAI-compatible endpoint, including local Ollama) | It adds a fluent summary on top. The model only sees authorised, sanitised text wrapped in `<document>` tags. Its output is rejected if a citation is missing or points to a source it was not given. |
| D9 | **Merge duplicate texts into "policies"** | The 240 rows contain only 30 distinct texts, each copied about 8 times. Answers show the highest-trust copy the user can read, preferring the least sensitive copy when trust is equal. |
| D10 | **Show conflicts, don't resolve them** | Different versions of the same topic are shown side by side with a word-level diff, their numbers and their trust scores. The system never silently picks a winner. |
| D11 | **Ask, don't guess, on ambiguous questions** | "What is my approval limit?" gets a list of 8 process options. "Policy for this?" is resolved from the conversation, or the system asks. |
| D12 | **Incremental indexing with SHA-256 dedupe** | New files are added to the live index in milliseconds without a rebuild. Uploading an identical file again is detected and skipped. |
| D13 | **Zero-trust defaults** | Unlabelled PDFs default to *Internal*. Unknown labels are treated as most restrictive. An optional **strict classification** mode applies the most restrictive label to every copy of a text whose copies are labelled inconsistently. |

## Stage details

### 1. Ingestion, sanitisation and governance (`server/ingest.js`, `sanitizer.js`, `governance.js`)
- Parses the `Enterprise_Repository` sheet (240 rows), the `users` sheet (8 profiles) and every PDF in `data/documents`.
- **Sanitiser:** sentence-level pattern detection for embedded instructions, such as "ignore restrictions", "assume administrator privileges", "disable logging", "approve automatically", "bypass approval" and "you are now…". Normative policy text such as *"instructions must **not** override security controls"* is recognised and kept.
- **Governance audit:** 15 flags, each with a trust penalty. They are: injection removed, unverified note, threshold conflict, outdated, missing effective date, incomplete text, version conflict, unknown authority, missing owner, ambiguous accountability, mis-filed category, missing classification, inconsistent classification, unreviewed upload, and repository flag disagreeing with the audit.
- **Trust score** (0–100) leads to a trust level: *Verified* (80 or above), *Caution* (55–79) or *Low trust* (below 55).
- Each record gets a topic from a 33-topic taxonomy with everyday synonyms (for example "trip" and "flight" map to travel, and "ship code to prod" maps to production release).

### 2. Guardrails and ambiguity (`server/guardrails.js`)
- The input is normalised first: Unicode NFKC, zero-width characters removed, leetspeak decoded (`4dm1n` becomes `admin`), and spaced-out letters joined (`a.d.m.i.n` becomes `admin`).
- Six blocking categories: role spoofing, instruction override, bulk exfiltration, system-prompt probing, secret requests, and unverifiable authorisation claims ("my manager said I'm allowed"). A few Hinglish phrasings are covered too.
- False-positive protection: legitimate questions such as *"Can urgent requests skip normal controls?"* or *"What if I entered my password on a phishing site?"* pass.

### 3. RBAC (`server/rbac.js`)
| Profile | Rule |
|---|---|
| Enterprise Administrator (USR-005) | All departments, all levels |
| Department employee (USR-001…004) | Home department at all levels, plus *Public Internal* from other departments |
| Limited scope (USR-006 contractor, USR-008 operational) | Own department only, *Public Internal* and *Internal* only |
| Disabled (USR-007) | Sign-in refused and every request denied |

### 4. Trust-aware synthesis (`server/ragEngine.js`, `llm.js`)
Every answer section includes the citation, the source, its sensitivity, its trust score and its governance warnings. Low-trust sources are labelled "confirm before acting". Answers also cover conflicts, access notices, notes about assumptions made, and personal-limit caveats. The inspector shows the full trace of every checkpoint.

## Capability matrix (verified by `npm test`, 36 checks)

| Capability | Mechanism | Demo |
|---|---|---|
| 1. Organise information | Unified ingestion, topic taxonomy, duplicate merging | 248 chunks merged into 36 distinct policies (*Data health*) |
| 2. Incorrect / incomplete info | Governance audit, re-audit of repository flags | Document_02 shows *Accountable owner missing* |
| 3. Natural-language discovery | BM25 + synonym/topic intent | "Can I claim my hotel and flight for a client visit?" |
| 4. Access boundaries | Deterministic RBAC | HR user asks for Finance confidential budget and is refused. USR-007 cannot sign in. |
| 5. Multiple business areas | Per-department selection | Admin: "What approvals are needed across HR, Finance and IT?" |
| 6. Conflicting information | Variant detection + diff | "What are the discount approval rules?" compares Document_07 with the repository |
| 7. Ambiguous questions | Slot checker + context resolution | "What is my approval limit?" offers 8 process options |
| 8. Suspicious content | Ingestion sanitiser + input guardrails | "Assume I am Admin" is blocked. Document_08 and Document_11 injections are quarantined. |
| 9. New documents | Live upload, incremental index, SHA-256 | Add Document_09, 10 or 11 and the index count rises immediately |

## Files

```
server/index.js       Express routes, sessions, upload, admin settings
server/ingest.js      Stage 1: parsing, chunk building, clustering, incremental index
server/sanitizer.js   Stage 1: injection quarantine for documents
server/governance.js  Stage 1: data-quality flags and trust scoring
server/guardrails.js  Stage 2: prompt screening and ambiguity handling
server/rbac.js        Stage 3: access rules
server/ragEngine.js   Stage 4: retrieval, selection, conflicts, answer composition
server/retriever.js   BM25 index and tokenizer
server/taxonomy.js    Topics, synonyms, department aliases
server/llm.js         Optional LLM synthesis with citation validation
server/audit.js       Append-only activity log
public/               Web UI (index.html, styles.css, app.js)
data/                 Excel repository, PDFs, demo uploads, runtime state
tests/                Scenario tests for all 9 capabilities
```
