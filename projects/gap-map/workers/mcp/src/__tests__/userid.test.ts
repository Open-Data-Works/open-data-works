import { describe, it, expect } from "vitest";
import { mcpUserId } from "../userid.js";

describe("mcpUserId", () => {
  // Regression guard: the OAuth provider parses codes/tokens as userId:grantId:secret
  // via split(":") and rejects anything that isn't exactly 3 parts. A colon in the
  // userId breaks the /token exchange (400 invalid_grant "Invalid authorization code format").
  it("contains no colon", () => {
    expect(mcpUserId(12345)).not.toContain(":");
  });

  it("is stable and namespaced to the github provider", () => {
    expect(mcpUserId(12345)).toBe("github_12345");
  });
});
