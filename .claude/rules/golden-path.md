# Golden Path Principle

Apply this before implementing any external interface: API endpoint, CLI command, config field, new worker, or new package.

---

## The two questions

Before shipping any interface, answer both:

1. **What is the wrong thing an agent or user could do?**
   Make it fail fast with a helpful error, or make it structurally impossible.

2. **What is the right thing?**
   Make it the obvious first step. Write a skill for it.

If you can't answer question 1, you don't understand the failure modes yet. If you can't answer question 2, the happy path isn't defined.

---

## Examples for this codebase

**Adding a new API endpoint:**

- Wrong thing: agent adds an endpoint that queries D1 without a LIMIT, causes full-table scans in production.
- Right thing: every list endpoint enforces `Math.min(limit, 500)`. Documented in `workers/api/src/routes/`.

**Writing a government's website:**

- Wrong thing: a script or an AI session sets `government_websites.website_url` directly because the
  URL "looks right". Nobody can later tell where it came from, and a wrong URL is unfixable.
- Right thing: insert a `website_candidates` row with its `source`, then let verification fetch
  it and record the verdict and evidence; only an `accepted` candidate updates
  `government_websites.website_url`.

**Adding a new worker:**

- Wrong thing: worker added without `lint`/`type-check` scripts — Turbo silently skips it, CI appears green.
- Right thing: use `.claude/skills/add-worker/SKILL.md` so the worker declares all required scripts (`lint`, `type-check`, `test`).

---

## Documentation must be generated, not written

If a description, error message, or doc comment mentions a value defined in code — import the code. Do not copy the value.

```typescript
// YES — stays in sync when a category is added
const validCategories = Object.keys(VENDOR_FINGERPRINTS).join(", ");
console.error(`Unknown category. Valid categories: ${validCategories}`);

// NO — goes stale when a category is added
console.error("Unknown category. Valid categories: meetings, budget_finance, ...");
```

---

## Every new registry needs a completeness test

A registry is any list of valid values that gates behavior (civic categories, gov_type values, flow-status vocabularies).

```typescript
// Pattern: verify every flow-status value a route can emit is one the completeness
// test actually enumerates — same shape regardless of which registry it's for.
it("recordMeetingsExtraction only emits statuses the test enumerates", () => {
  const known = ["resolved", "unresolved", "unreachable", "no_evidence"];
  expect(possibleStatuses).toEqual(expect.arrayContaining(known));
});
```

---

## Write the skill before or alongside the code

The skill defines the golden path. The code enforces it. The tests verify it.

If you implement something and there is no skill for it, write the skill before closing the task.

---

## Applying this to new work

**Before implementing:**

1. Read this file
2. Answer the two questions above
3. Identify failure modes — add validation: an ESLint rule, a `tsc` constraint, or a test
4. Define the happy path — check if a skill exists; write one if not

**After implementing:**

1. Is there a completeness test?
2. Is there a skill for the happy path?
3. Are description values hardcoded that should be computed from imports?

If any answer is no, fix it before closing the task.
