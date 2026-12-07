// Stable user identifier passed to the OAuth provider's completeAuthorization().
//
// CRITICAL: must not contain a colon.
//
// @cloudflare/workers-oauth-provider formats its authorization codes, access
// tokens, and refresh tokens as `${userId}:${grantId}:${secret}` and parses them
// with `code.split(":")`, rejecting anything that is not EXACTLY 3 segments:
//
//   const codeParts = code.split(":");
//   if (codeParts.length !== 3)
//     return createErrorResponse("invalid_grant", "Invalid authorization code format");
//
// A userId like `github:123` injects a 4th segment, so the /token exchange always
// fails with 400 invalid_grant even though GitHub auth succeeded. Keep it colon-free.
export function mcpUserId(githubId: number): string {
  return `github_${githubId}`;
}
