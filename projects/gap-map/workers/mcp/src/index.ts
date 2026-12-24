import { USER_AGENT } from "@gap-map/core/polite-get";
import { OAuthProvider, getOAuthApi } from "@cloudflare/workers-oauth-provider";
import type { OAuthProviderOptions, AuthRequest } from "@cloudflare/workers-oauth-provider";
import { handleMcp } from "./dispatch.js";
import { mcpUserId } from "./userid.js";
import type { Env } from "./tools.js";

// ── GitHub OAuth helpers ────────────────────────────────────────────────────

interface GitHubUser {
  id: number;
  login: string;
}

interface GitHubTokenResponse {
  access_token: string;
  token_type: string;
  scope: string;
  error?: string;
}

async function exchangeGitHubCode(
  code: string,
  clientId: string,
  clientSecret: string,
  redirectUri: string,
): Promise<GitHubTokenResponse> {
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
    }),
  });
  return res.json();
}

async function getGitHubUser(token: string): Promise<GitHubUser> {
  const res = await fetch("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${token}`, "User-Agent": USER_AGENT },
  });
  return res.json();
}

// ── MCP handler — receives requests after OAuth validation ──────────────────

const mcpHandler = {
  fetch: (req: Request, env: Env): Promise<Response> => handleMcp(req, env),
};

// ── Auth/default handler — OAuth flow + GitHub callback ─────────────────────
// Forward-declare opts so authHandler can call getOAuthApi(opts, env) at request
// time, breaking the circular dependency between authHandler and opts.
// eslint-disable-next-line prefer-const -- forward declaration to break circular ref with authHandler
let opts!: OAuthProviderOptions<Env>;

const authHandler = {
  async fetch(req: Request, env: Env): Promise<Response> {
    const api = getOAuthApi(opts, env);
    const url = new URL(req.url);

    // CORS preflight
    if (req.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
        },
      });
    }

    // Step 1: Claude.ai hits /authorize — redirect to GitHub
    if (url.pathname === "/authorize") {
      const oauthReq = await api.parseAuthRequest(req);
      const callbackUrl = `${url.origin}/callback`;

      // Encode OAuth request state so we can retrieve it after GitHub redirects back
      const state = btoa(JSON.stringify(oauthReq));

      const ghUrl = new URL("https://github.com/login/oauth/authorize");
      ghUrl.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
      ghUrl.searchParams.set("redirect_uri", callbackUrl);
      ghUrl.searchParams.set("scope", "read:user");
      ghUrl.searchParams.set("state", state);

      return Response.redirect(ghUrl.toString(), 302);
    }

    // Step 2: GitHub redirects back with ?code=...&state=...
    if (url.pathname === "/callback") {
      const code = url.searchParams.get("code");
      const stateParam = url.searchParams.get("state");

      if (!code || !stateParam) {
        return new Response("Missing code or state from GitHub", { status: 400 });
      }

      // Decode the original OAuth request
      let oauthReq: AuthRequest;
      try {
        oauthReq = JSON.parse(atob(stateParam)) as AuthRequest;
      } catch {
        return new Response("Invalid state parameter", { status: 400 });
      }

      const callbackUrl = `${url.origin}/callback`;

      // Exchange GitHub code for token
      const ghToken = await exchangeGitHubCode(
        code,
        env.GITHUB_CLIENT_ID,
        env.GITHUB_CLIENT_SECRET,
        callbackUrl,
      );

      if (ghToken.error ?? !ghToken.access_token) {
        return new Response(`GitHub auth failed: ${ghToken.error ?? "no token"}`, { status: 400 });
      }

      // Get GitHub user identity
      const ghUser = await getGitHubUser(ghToken.access_token);

      // Complete the MCP OAuth flow — issue an access token for Claude.ai
      const { redirectTo } = await api.completeAuthorization({
        request: oauthReq,
        // colon-free — see mcpUserId: the provider's code/token format is userId:grantId:secret
        userId: mcpUserId(ghUser.id),
        scope: oauthReq.scope,
        metadata: { githubLogin: ghUser.login },
        props: { githubId: ghUser.id, githubLogin: ghUser.login },
      });

      return Response.redirect(redirectTo, 302);
    }

    return new Response("Not found", { status: 404 });
  },
};

// ── Worker export ────────────────────────────────────────────────────────────

opts = {
  apiRoute: "/mcp",
  apiHandler: mcpHandler,
  defaultHandler: authHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/token",
  clientRegistrationEndpoint: "/register",
  accessTokenTTL: 365 * 24 * 60 * 60, // 1 year — no re-auth required
};

export default new OAuthProvider(opts);
