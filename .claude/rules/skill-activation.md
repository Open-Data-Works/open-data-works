# Skill Activation Patterns

Reference for agents authoring and invoking skills in this repo.

---

## Directive descriptions: 100% vs 37%

**Finding:** Skill descriptions in directive format achieve ~100% activation. Passive descriptions achieve ~37%.

### The pattern

```
[Role designation]. ALWAYS invoke this skill when [specific trigger conditions].
Do not [wrong approach] — use this skill first to [what you accomplish].
```

### Why it works

1. **"ALWAYS"** is explicit. "Use when" is optional phrasing.
2. **"invoke this skill when X"** creates a clear trigger-action binding.
3. **"Do not X"** closes the loophole — without it, agents reason around the skill.
4. **"use this skill first"** prioritizes the skill over ad-hoc reasoning.

### Examples

**Directive (high activation):**

```
Worker author. ALWAYS invoke this skill when adding a new Cloudflare Worker to gap-map.
Do not create the files manually without following this checklist — use this skill first
to ensure all 9 sync points are complete.
```

**Passive (low activation):**

```
Use this skill when you need to add a new worker. It lists the steps.
```

---

## When to invoke vs. when not to

- Description says "ALWAYS invoke when X" and you're doing X → invoke
- Description is vague ("Use when helpful") → reason from first principles instead
- After following a skill that was wrong → fix the skill in the same session

---

## Measurement

Test a skill's activation: create a situation matching the trigger and ask — do you naturally think of the skill? If not, the description is passive. Rewrite it.

A skill that fires when it shouldn't is harmless (users skip it). A skill that should have fired but didn't wastes session time on from-scratch reasoning.
