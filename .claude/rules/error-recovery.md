# Error Recovery Protocol

## The Stop hook: error-detector

`.claude/hooks/error-detector.mjs` fires automatically after every Claude turn via the `Stop` hook in `.claude/settings.json`. It scans the last assistant message for error-acknowledgment phrases and re-activates Claude with a structured root-cause prompt when one is found.

**You do not need to invoke this manually.** It runs on every turn.

---

## When to add a new trigger phrase

ALWAYS add a new phrase to `TRIGGERS` in `.claude/hooks/error-detector.mjs` when:

- A mistake you made reached a human and required correction
- You used a specific phrase to acknowledge it that isn't already in the list
- A session summary introduced a false claim that you acted on without verifying

**How to add:**

1. Open `.claude/hooks/error-detector.mjs`
2. Add the lowercase phrase to the `TRIGGERS` array at the top
3. Commit with reason: `chore: add error trigger phrase — [what error it catches]`

**Rules:**

- Never remove a trigger. If it over-fires, tighten the phrasing — don't delete it.
- Keep all phrases lowercase (the hook lowercases Claude's text before matching).

---

## What happens when the hook fires

The hook outputs `decision: "block"` with `additionalContext`, which re-activates Claude with:

> You acknowledged a significant error. Before continuing, do all three:
> (1) Diagnose exactly why it happened — false prior? skipped reading the docs? wrong inference from code alone?
> (2) Identify what information would have prevented it.
> (3) Propose and implement a concrete fix right now — a rule in `.claude/rules/`, a comment at the point of failure, or a test. Do not just acknowledge and move on.

Claude must complete all three steps before resuming the original task.

---

## Current trigger phrases

See the `TRIGGERS` constant in `.claude/hooks/error-detector.mjs` — that file is the single source of truth.

---

## Recursion guard

`stop_hook_active: true` is set by Claude Code when the Stop hook itself triggered the current turn. The script exits 0 immediately — no infinite loop.
