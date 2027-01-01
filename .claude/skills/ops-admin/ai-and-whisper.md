# AI readers and the Whisper test

Part of the ops-admin skill. How to run a query, definitions and admin keys are in `SKILL.md`.

## AI readers (Workers AI, `.claude/rules/ai-readers.md`)

`POST /admin/ai-read/agenda-items {lines: [{page, text}], rule_items?}` reads one AgendaCenter
agenda's text lines with the AgendaCenter AI reader (`core/src/agenda-ai.ts`) and returns the
checked items (page, lines, evidence, confidence), what it dropped, `costUsd` and `max_call_usd`.
Stateless: the loader (`agenda-items-load.mjs --platform agendacenter --reader ai --budget-usd N`)
keeps the ledger and stops before the budget. A budget comes from the chief or the principal; the
AgendaCenter AI items stay unpublishable until a hand check clears the gate. Never use the
Cloudflare `execute` tool for this.

## Whisper accuracy test (Workers AI, under $1)

Principal's decision 2026-12-06: test Whisper on 10 public MeetingBank meetings, total spend under
$1. `POST /admin/whisper-test {audio_url, byte_start, byte_end, duration_seconds}` (api worker `[ai]`
binding, core `whisper-test.ts`) transcribes one slice (≤ 8 MB, ≤ 20 min, https on huggingface.co /
zenodo.org only) and returns the text, `duration_seconds` and `est_cost_usd` (list price
`WHISPER_USD_PER_MINUTE`). The route keeps no state: add the costs up yourself and stop before
`budget_usd`. Compare to MeetingBank's reference transcripts for word error rate; report it on the
Desk. Never use the Cloudflare `execute` tool for this.
