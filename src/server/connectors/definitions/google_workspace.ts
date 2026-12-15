import { z } from "zod";
import { registerConnector } from "../registry";
import type { ConnectorContext } from "../types";
import { judge, plannedAction } from "./helpers";

const SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/spreadsheets",
  // Meet transcripts of interviews (read only); reconnect the account once after upgrading to grant it
  "https://www.googleapis.com/auth/meetings.space.readonly",
  // jobs mailbox ingest (read mail, label processed mail); reconnect the account once after upgrading to grant it
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.modify",
];

export async function googleAccessToken(ctx: ConnectorContext): Promise<string> {
  const { client_secret, refresh_token } = ctx.credentials;
  const clientId = ctx.config.clientId as string | undefined;
  if (!clientId || !client_secret || !refresh_token)
    throw new Error("Client id, client secret and a granted refresh token are needed");
  const res = await ctx.fetch(
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret,
        refresh_token,
        grant_type: "refresh_token",
      }).toString(),
    },
    { action: "token", mask: [client_secret, refresh_token] },
  );
  if (res.status >= 400)
    throw new Error(`Google refused the sign-in (HTTP ${res.status}). Reconnect the account.`);
  const b = (await res.json()) as { access_token?: string };
  if (!b.access_token) throw new Error("Google did not return a token");
  return b.access_token;
}

registerConnector({
  id: "google_workspace",
  name: "Google Workspace",
  group: "Email and Calendar",
  icon: "calendar",
  availability: "planned",
  availabilityNote:
    "Connection test works now. Meet interviews, recordings and Gmail arrive in Phase 3.",
  description:
    "Gmail, Calendar, Meet links with recordings and transcripts, Drive and Sheets, owned by the interview account.",
  endpointsVerified: true,
  auth: "oauth2",
  docsUrl: "https://developers.google.com/identity/protocols/oauth2/web-server",
  configSchema: z.object({
    clientId: z.string().trim().max(200).optional(),
    interviewAccount: z.string().trim().email().optional(),
  }),
  configLabels: {
    clientId: { label: "OAuth client id" },
    interviewAccount: { label: "Interview account", help: "The account that owns Meet interviews" },
  },
  credentials: [
    { key: "client_secret", label: "OAuth client secret", secret: true, required: true },
    {
      key: "refresh_token",
      label: "Refresh token",
      secret: true,
      required: true,
      help: "Filled in by Connect with Google.",
    },
    {
      key: "service_account_json",
      label: "Service account key (delegation, optional)",
      secret: true,
      help: "Instead of the OAuth grant: a service account with domain wide delegation acting as the interview account. Used for Meet transcripts.",
    },
  ],
  requiredScopes: SCOPES,
  oauth: {
    scopes: SCOPES,
    authorizeUrl: (ctx, p) =>
      `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
        client_id: String(ctx.config.clientId ?? ""),
        redirect_uri: p.redirectUri,
        response_type: "code",
        access_type: "offline",
        prompt: "consent",
        scope: SCOPES.join(" "),
        state: p.state,
        code_challenge: p.codeChallenge,
        code_challenge_method: "S256",
      })}`,
    async exchange(ctx, p) {
      const res = await ctx.fetch(
        "https://oauth2.googleapis.com/token",
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            code: p.code,
            client_id: String(ctx.config.clientId ?? ""),
            client_secret: ctx.credentials.client_secret ?? "",
            redirect_uri: p.redirectUri,
            grant_type: "authorization_code",
            code_verifier: p.codeVerifier,
          }).toString(),
        },
        { action: "oauth_exchange", mask: [p.code] },
      );
      if (res.status >= 400) throw new Error(`Google refused the code (HTTP ${res.status})`);
      const b = (await res.json()) as { refresh_token?: string; scope?: string };
      if (b.refresh_token) await ctx.saveCredentials({ refresh_token: b.refresh_token });
      return { scopes: (b.scope ?? "").split(" ").filter(Boolean) };
    },
  },
  async test(ctx) {
    const token = await googleAccessToken(ctx);
    const res = await ctx.fetch(
      "https://www.googleapis.com/oauth2/v3/userinfo",
      { headers: { authorization: `Bearer ${token}` } },
      { action: "test" },
    );
    return judge(res, "Connected to Google Workspace.", (b) => b?.email);
  },
  actions: [
    plannedAction("create_meet", "Create a Meet interview", "Phase 3"),
    {
      name: "poll_jobs_mailbox",
      label: "Read the jobs mailbox (Gmail)",
      description:
        "Reads new mail in the connected Gmail account and turns CVs into applications (Capture, jobs mailbox). dry_run only counts what it would read.",
      write: true,
      input: z.object({}),
      async run(ctx, _i, { dryRun }) {
        const { pollMailbox } = await import("../../capture/mailbox/ingest");
        return pollMailbox(ctx.db, ctx.workspaceId, { dryRun });
      },
    },
  ],
});
