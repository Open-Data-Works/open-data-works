# SYSTEM.md — Constitutional Layer

> This file is protected. Human sign-off required to modify.

## Principles

1. **Progressive Discovery** — load context on demand, not all upfront
2. **Context Economy** — every line in CLAUDE.md costs tokens every session
3. **Single Source of Truth** — one place per piece of knowledge, no duplication
4. **Autonomy Boundaries** — act within scope, escalate outside it
5. **Constitutional Constraints** — prohibitions are specific ("never commit placeholder IDs"), not general ("write clean code")
6. **Codified Enforcement** — anything that must be consistent belongs in code/schema/validator, not prose

## Authority Hierarchy

```
SYSTEM.md > migrations/*.sql (D1 schema) > CLAUDE.md > AGENTS.md > agent reasoning
```

## Guardrail Hierarchy

```
Schema + linters + type-check + tests         ← hardest (CI fails, pre-commit blocks)
Skills (.claude/skills/)                      ← codified procedures agents follow
Prose rules (CLAUDE.md, AGENTS.md, .claude/rules/)
CI (GitHub Actions)
Manual testing                                ← softest
```

When a class of error escapes the top layer, codify an automated check (an ESLint rule, a `tsc` constraint, or a test) — do not add a prose rule.

## Protected Files

- `SYSTEM.md` — this file; human sign-off required
- `.claude/settings.json` — hook configuration; human sign-off required
- `migrations/*.sql` — D1 schema; migrations are append-only, never edit an applied migration
- `pnpm-workspace.yaml` — monorepo package graph; changes affect every build and test run

## Self-Improvement Protocol

When any of these fire, improve the system:

- Error reached a human → add a validator check
- Agent reasoned from scratch on a repeatable task → write or extend a skill
- Prose rule was violated → move the rule to the validator
- Skill step was wrong → fix the skill in the same session

**Before implementing any new external interface** (API endpoint, queue message schema, D1 migration, new package): read `.claude/rules/golden-path.md` and answer the two questions. Do not start implementation until the golden path is defined and the failure modes are identified.

**After completing any new external interface**: if there is no skill for the happy path, write one. If there is no completeness test, write one. If any description hardcodes values that live in code, compute them from imports instead.

## Escalation

Before modifying CLAUDE.md, AGENTS.md, or any file in `.claude/` — confirm with the user.
For self-improvement decisions that span multiple files — read this file first.
For any change to a D1 migration file — stop and get explicit approval; migrations cannot be rolled back in production.
