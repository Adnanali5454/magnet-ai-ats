import { z } from "zod";
import { registerConnector } from "../registry";
import type { ConnectorContext } from "../types";
import { cfg, judge, plannedAction } from "./helpers";
import { ProviderError } from "../../comms/providers/types";
import { buildGraphSend, readGraphSend } from "../../comms/providers/email";

/** App-only Microsoft Graph token (client credentials). Cached in the credential store until close to expiry. */
export async function graphToken(ctx: ConnectorContext): Promise<string> {
  const tenant = cfg<string>(ctx, "tenantId"),
    clientId = cfg<string>(ctx, "clientId"),
    secret = ctx.credentials.client_secret;
  if (!tenant || !clientId || !secret)
    throw new Error("Tenant, client id and client secret are needed");
  const res = await ctx.fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: secret,
        scope: "https://graph.microsoft.com/.default",
        grant_type: "client_credentials",
      }).toString(),
    },
    { action: "token", mask: [secret] },
  );
  if (res.status === 401 || res.status === 400 || res.status === 403)
    throw new Error(
      `Microsoft refused the sign-in (HTTP ${res.status}). Check tenant, client id and secret.`,
    );
  if (res.status >= 400) throw new Error(`Microsoft answered HTTP ${res.status} at sign-in.`);
  const body = (await res.json()) as { access_token?: string };
  if (!body.access_token) throw new Error("Microsoft did not return a token");
  return body.access_token;
}

registerConnector({
  id: "microsoft_365",
  name: "Microsoft 365",
  group: "Email and Calendar",
  icon: "mail",
  availability: "planned",
  availabilityNote:
    "Connection test and sending email from the shared mailbox (communication hub) work now. Calendars and Teams meetings arrive in Phases 1 and 3.",
  description:
    "Send email as a recruiter or shared mailbox, read jobs@, calendars, Teams meetings and transcripts, Teams alerts, Excel Online and OneDrive.",
  endpointsVerified: true,
  auth: "oauth2",
  docsUrl: "https://learn.microsoft.com/graph/auth-v2-service",
  modes: ["native", "via_hris"],
  defaultMode: "via_hris",
  configSchema: z.object({
    tenantId: z.string().trim().max(100).optional(),
    clientId: z.string().trim().max(100).optional(),
    sharedMailbox: z.string().trim().email().optional(),
  }),
  configLabels: {
    tenantId: { label: "Directory (tenant) id" },
    clientId: { label: "Application (client) id" },
    sharedMailbox: { label: "Shared mailbox", help: "For example jobs@example.com" },
  },
  credentials: [
    { key: "client_secret", label: "Client secret", secret: true, required: true },
    {
      key: "teams_webhook_url",
      label: "Teams ops chat webhook",
      secret: true,
      help: "Optional. Incoming webhook or Workflows URL for the Magnet Ops chat; used for alerts.",
    },
    {
      key: "teams_group_webhook_url",
      label: "Teams group chat flow address",
      secret: true,
      help: "Optional. A Workflows address that posts into a group chat, for example the founders' chat.",
    },
    {
      key: "teams_person_webhook_url",
      label: "Teams message-a-person flow address",
      secret: true,
      help: "Optional. A Workflows address that messages the person named in the `recipient` field.",
    },
  ],
  requiredScopes: [
    "Mail.Send",
    "Mail.Read",
    "Calendars.ReadWrite",
    "OnlineMeetings.ReadWrite.All",
    "Files.ReadWrite.All",
  ],
  async test(ctx) {
    const token = await graphToken(ctx);
    const res = await ctx.fetch(
      "https://graph.microsoft.com/v1.0/organization?$select=displayName",
      { headers: { authorization: `Bearer ${token}` } },
      { action: "test" },
    );
    return judge(res, "Connected to Microsoft 365.", (b) => b?.value?.[0]?.displayName);
  },
  actions: [
    plannedAction("send_mail", "Send email", "Phase 1"),
    {
      name: "poll_jobs_mailbox",
      label: "Read the jobs mailbox",
      description:
        "Reads new mail in the shared jobs mailbox and turns CVs into applications (Capture, jobs mailbox). dry_run only counts what it would read. Needs Mail.Read (Mail.ReadWrite to tag processed mail) on the mailbox.",
      write: true,
      input: z.object({}),
      async run(ctx, _i, { dryRun }) {
        const { pollMailbox } = await import("../../capture/mailbox/ingest");
        return pollMailbox(ctx.db, ctx.workspaceId, { dryRun });
      },
    },
  ],
  channels: {
    // email for the communication hub: app-only Graph sendMail from the shared mailbox
    email: async (ctx, m) => {
      const mailbox = ctx.config.sharedMailbox as string | undefined;
      if (!mailbox) throw new ProviderError("Set the shared mailbox first", true, "not_set_up");
      let token: string;
      try {
        token = await graphToken(ctx);
      } catch (e) {
        throw new ProviderError(e instanceof Error ? e.message : String(e), false, "sign_in");
      }
      const ref = String((m.params as { clientRef?: string } | undefined)?.clientRef ?? "");
      const req = buildGraphSend(mailbox, token, m.to[0], m.subject ?? "", m.body ?? "", ref);
      try {
        const res = await ctx.fetch(req.url, req.init, { action: "send_message", mask: [token] });
        return readGraphSend(res.status, await res.text(), ref);
      } catch (e) {
        if (e instanceof ProviderError) throw e;
        throw new ProviderError(e instanceof Error ? e.message : String(e), false, "network");
      }
    },
  },
});
