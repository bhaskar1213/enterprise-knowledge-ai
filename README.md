# Aegis: Enterprise Knowledge Intelligence & Secure AI Assistant

A zero-trust knowledge assistant built for the HCLTech Campus Hiring Hackathon. Employees ask policy
questions in plain language. Every answer passes five checkpoints (identity, guardrails, clarity,
access and trust) and is quoted from a cited source with its trust audit attached.

## Quick start

```bash
npm install
npm start          # then open http://localhost:3000
npm test           # 36 checks across all 9 hackathon capabilities
```

On Windows, you can simply double-click `start-windows.bat`. Requires Node.js 18 or newer.

## Highlights

- **Badge sign-in** from the `users` sheet. Chat claims such as "assume I'm the admin" can't change access.
- **Injected instructions in documents are quarantined at ingestion.** This covers 50 sources in the dataset plus the demo uploads.
- **The repository's own Trust_Flag is re-audited.** 45 rows marked "Trusted" actually carry caveats.
- **Conflicts are shown side by side** with a word-level diff instead of being silently resolved.
- **Ambiguous questions get clarifying options**, and "this" is resolved from the conversation.
- **Live upload** with incremental indexing and SHA-256 deduplication.
- **Works fully offline**, with an optional Gemini or OpenAI-compatible summary layer.

See **INSTRUCTION_MANUAL.md** for step-by-step usage, a demo script and deployment, and
**ARCHITECTURE.md** for the design decisions.
