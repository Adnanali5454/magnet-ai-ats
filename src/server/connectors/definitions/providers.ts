import { z } from "zod";
import { keyed } from "./keyed";
import { cfg } from "./helpers";
import { registerConnector } from "../registry";
import { plannedAction } from "./helpers";

const bearer = (t: string) => ({ headers: { authorization: `Bearer ${t}` } });
const notSet = (m: string) => ({ ok: false as const, message: `Not set up: ${m}` });
const secret = (key: string, label: string, help?: string) => ({
  key,
  label,
  secret: true,
  required: true,
  help,
});

// ---- Messaging (Gupshup, MSG91, Spur and Sigmo live in messaging.ts) -------------------------------------------------------
keyed({
  id: "slack",
  name: "Slack",
  group: "Messaging",
  icon: "hash",
  availability: "planned",
  verified: true,
  docsUrl: "https://api.slack.com/methods/auth.test",
  availabilityNote: "Connection test works now. Alerts and notifications arrive in Phase 6.",
  description: "Optional. Same notifications as Teams, posted to a Slack channel.",
  config: { channel: z.string().trim().max(80).optional() },
  configLabels: { channel: { label: "Default channel", placeholder: "#hiring" } },
  credentials: [secret("bot_token", "Bot token")],
  request: (ctx) => ({
    url: "https://slack.com/api/auth.test",
    init: { method: "POST", ...bearer(ctx.credentials.bot_token) },
    mask: [ctx.credentials.bot_token],
  }),
  accept: (b) => (b?.ok === false ? `Slack says: ${String(b.error ?? "not ok")}` : null),
  account: (b) => b?.team,
  planned: [["post_message", "Post a message", "Phase 6"]],
});
keyed({
  id: "telegram",
  name: "Telegram",
  group: "Messaging",
  icon: "send",
  availability: "planned",
  verified: true,
  docsUrl: "https://core.telegram.org/bots/api#getme",
  availabilityNote: "Connection test works now. Notifications arrive in Phase 6.",
  description: "A bot that posts alerts and notifications to a Telegram chat.",
  config: { chatId: z.string().trim().max(50).optional() },
  configLabels: { chatId: { label: "Chat id" } },
  credentials: [secret("bot_token", "Bot token")],
  request: (ctx) => ({
    url: `https://api.telegram.org/bot${ctx.credentials.bot_token}/getMe`,
    mask: [ctx.credentials.bot_token],
  }),
  accept: (b) => (b?.ok === false ? "Telegram refused the bot token" : null),
  account: (b) => b?.result?.username,
  planned: [["send_message", "Send a message", "Phase 6"]],
});

// ---- Social and Ads ---------------------------------------------------------------------------------------------------
keyed({
  id: "mailchimp",
  name: "Mailchimp",
  group: "Social and Ads",
  icon: "megaphone",
  availability: "planned",
  verified: true,
  docsUrl: "https://mailchimp.com/developer/marketing/api/root/",
  modes: ["via_hris", "native"],
  defaultMode: "via_hris",
  availabilityNote:
    "Connection test works now. Talent pool audiences and campaigns arrive in Phase 6.",
  description: "Talent pool audiences, tags, campaign sends and unsubscribe sync.",
  credentials: [secret("api_key", "API key", "Ends with a dash and the server, for example -us21")],
  request: (ctx) => {
    const key = ctx.credentials.api_key ?? "";
    const dc = /-([a-z]+\d+)$/.exec(key)?.[1];
    if (!dc)
      return {
        ok: false,
        message: "The API key should end with a dash and a server such as -us21.",
      };
    return {
      url: `https://${dc}.api.mailchimp.com/3.0/ping`,
      init: {
        headers: { authorization: `Basic ${Buffer.from(`magnet:${key}`).toString("base64")}` },
      },
      mask: [key],
    };
  },
  planned: [["add_to_audience", "Add to an audience", "Phase 6"]],
});
keyed({
  id: "meta",
  name: "Meta (Facebook and Instagram)",
  group: "Social and Ads",
  icon: "facebook",
  availability: "live",
  verified: true,
  docsUrl: "https://developers.facebook.com/docs/marketing-api/guides/lead-ads",
  availabilityNote:
    "Lead Ads capture is built: webhook, backfill, field mapping and health check. Page posts and the Conversions API stay later. Needs Meta app review for leads_retrieval; confirm permission names in Meta's current docs.",
  description:
    "Lead Ads webhook and retrieval with backfill and a health check; page posts, Instagram and the optional Conversions API come later. Business verification is done.",
  config: {
    pageId: z.string().trim().max(50).optional(),
    appId: z.string().trim().max(50).optional(),
  },
  configLabels: {
    pageId: { label: "Page id", help: "The Facebook page that runs the lead ads." },
    appId: { label: "App id" },
  },
  credentials: [
    secret("access_token", "Page access token"),
    {
      key: "app_secret",
      label: "App secret",
      secret: true,
      help: "Used to check the X-Hub-Signature-256 of every webhook. Without it Magnet refuses webhooks.",
    },
    {
      key: "verify_token",
      label: "Webhook verify token",
      secret: true,
      help: "Any long random text. Paste the same text in Meta's webhook settings.",
    },
  ],
  requiredScopes: [
    "leads_retrieval",
    "pages_show_list",
    "pages_read_engagement",
    "pages_manage_metadata",
    "ads_management",
  ],
  request: (ctx) => ({
    url: "https://graph.facebook.com/v21.0/me?fields=id,name",
    init: bearer(ctx.credentials.access_token),
    mask: [ctx.credentials.access_token],
  }),
  account: (b) => b?.name,
  actions: [
    {
      name: "list_forms",
      label: "List lead forms",
      description: "Lists the page's lead forms so each can be mapped to a job.",
      write: false,
      input: z.object({}),
      async run(ctx) {
        const { listForms } = await import("../../capture/meta");
        const page = String(ctx.config.pageId ?? "");
        if (!page) throw new Error("Set the page id first");
        return { forms: await listForms(ctx, page) };
      },
    },
    {
      name: "subscribe_page",
      label: "Subscribe the page to lead webhooks",
      description:
        "Subscribes the app to the page's leadgen field so Meta posts new leads to Magnet.",
      write: true,
      input: z.object({}),
      async run(ctx, _i, { dryRun }) {
        const page = String(ctx.config.pageId ?? "");
        if (!page) throw new Error("Set the page id first");
        if (dryRun) return { dry_run: true, would: `subscribe page ${page} to leadgen` };
        const { subscribePage } = await import("../../capture/meta");
        return { subscribed: await subscribePage(ctx, page) };
      },
    },
    {
      name: "backfill_leads",
      label: "Fetch Lead Ads leads",
      description:
        "Pulls leads per form since a time (default: since the last backfill) to recover any the webhook missed. Leads already received are skipped.",
      write: true,
      input: z.object({
        since: z.string().datetime().optional(),
        form_id: z.string().max(40).optional(),
      }),
      async run(ctx, i: { since?: string; form_id?: string }, { dryRun }) {
        const { backfillLeads } = await import("../../capture/meta");
        return backfillLeads(ctx.db, ctx.workspaceId, {
          since: i.since ? new Date(i.since) : undefined,
          formId: i.form_id,
          dryRun,
        });
      },
    },
    {
      name: "check_health",
      label: "Check lead capture health",
      description:
        "Token, webhook subscription and whether leads are still arriving while ads are live.",
      write: false,
      input: z.object({}),
      async run(ctx) {
        const { metaHealth } = await import("../../capture/meta");
        return metaHealth(ctx.db, ctx.workspaceId, new Date(), false);
      },
    },
  ],
  async health(ctx) {
    const { metaHealth } = await import("../../capture/meta");
    const h = await metaHealth(ctx.db, ctx.workspaceId);
    const hard = h.checks.filter((c) => c.name !== "Leads arriving" && !c.ok);
    return { ok: hard.length === 0, message: h.message, account: h.account };
  },
  planned: [["publish_post", "Publish a page post", "Phase 6"]],
});
keyed({
  id: "linkedin",
  name: "LinkedIn",
  group: "Social and Ads",
  icon: "linkedin",
  availability: "live",
  verified: false,
  docsUrl: "https://learn.microsoft.com/linkedin/",
  availabilityNote:
    "Page sharing is built (share kit, share window, API post when LinkedIn allows). Comment capture is built but needs access granted by LinkedIn (Community Management API); it switches on by itself once the grant includes r_organization_social.",
  description:
    "Share job posts to the company page. Comment capture and Lead Gen Forms switch on when LinkedIn grants access.",
  config: {
    clientId: z.string().trim().max(100).optional(),
    organizationId: z.string().trim().max(50).optional(),
    memberId: z.string().trim().max(60).optional(),
    commentCapture: z.enum(["on", "off"]).optional(),
    extraScopes: z.string().trim().max(200).optional(),
  },
  configLabels: {
    clientId: { label: "Client id" },
    organizationId: { label: "Company page id" },
    memberId: { label: "Member id", help: "Only for posting as a person." },
    commentCapture: {
      label: "Comment capture",
      help: "Type on to read comments on tracked page posts. Needs access granted by LinkedIn; does nothing until then.",
    },
    extraScopes: {
      label: "Extra scopes",
      help: "After LinkedIn approves them, for example: w_organization_social r_organization_social. Then connect again.",
    },
  },
  credentials: [
    secret("access_token", "Access token", "Filled in by Connect with LinkedIn."),
    {
      key: "client_secret",
      label: "Client secret",
      secret: true,
      help: "Needed for Connect with LinkedIn.",
    },
  ],
  permissions: [
    { scope: "w_member_social", label: "Sharing posts as a person" },
    { scope: "w_organization_social", label: "Posting to the company page", needsApproval: true },
    {
      scope: "r_organization_social",
      label: "Reading comments on page posts",
      needsApproval: true,
    },
    { scope: "r_ads_leadgen_automation", label: "Lead Gen Forms", needsApproval: true },
  ],
  oauth: {
    scopes: ["openid", "profile", "w_member_social"],
    authorizeUrl: (ctx, p) =>
      `https://www.linkedin.com/oauth/v2/authorization?${new URLSearchParams({
        response_type: "code",
        client_id: String(ctx.config.clientId ?? ""),
        redirect_uri: p.redirectUri,
        state: p.state,
        scope: [
          "openid",
          "profile",
          "w_member_social",
          ...String(ctx.config.extraScopes ?? "")
            .split(/[\s,]+/)
            .filter(Boolean),
        ].join(" "),
      })}`,
    async exchange(ctx, p) {
      const res = await ctx.fetch(
        "https://www.linkedin.com/oauth/v2/accessToken",
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code: p.code,
            redirect_uri: p.redirectUri,
            client_id: String(ctx.config.clientId ?? ""),
            client_secret: ctx.credentials.client_secret ?? "",
          }).toString(),
        },
        { action: "oauth_exchange", mask: [p.code] },
      );
      if (res.status >= 400) throw new Error(`LinkedIn refused the code (HTTP ${res.status})`);
      const b = (await res.json()) as {
        access_token?: string;
        expires_in?: number;
        scope?: string;
      };
      if (!b.access_token) throw new Error("LinkedIn did not return a token");
      await ctx.saveCredentials(
        { access_token: b.access_token },
        { expiresAt: b.expires_in ? new Date(Date.now() + b.expires_in * 1000) : null },
      );
      return { scopes: (b.scope ?? "").split(/[\s,]+/).filter(Boolean) };
    },
  },
  request: (ctx) => ({
    url: "https://api.linkedin.com/v2/userinfo",
    init: bearer(ctx.credentials.access_token),
    mask: [ctx.credentials.access_token],
  }),
  account: (b) => b?.name,
  actions: [
    {
      name: "share_post",
      label: "Share a post",
      description:
        "Posts text (with the tracked apply link) to the company page, or as the connected person when the page permission is not granted. dry_run shows the exact request.",
      write: true,
      input: z.object({
        text: z.string().min(5).max(3000),
        as: z.enum(["organization", "member"]).optional(),
      }),
      async run(ctx, i: { text: string; as?: "organization" | "member" }, { dryRun }) {
        const { postToLinkedin } = await import("../../capture/linkedin");
        return postToLinkedin(ctx, i, dryRun);
      },
    },
    {
      name: "read_comments",
      label: "Read comments on a page post",
      description:
        "Reads comments of one company page post. Needs access granted by LinkedIn (r_organization_social); answers 'Waiting for LinkedIn access' until then.",
      write: false,
      input: z.object({ post_urn: z.string().min(5).max(200) }),
      async run(ctx, i: { post_urn: string }) {
        if (!ctx.scopesGranted.includes("r_organization_social"))
          return {
            ok: false,
            message: "Waiting for LinkedIn access: r_organization_social is not granted yet.",
          };
        const { fetchPostComments } = await import("../../capture/linkedin");
        const c = await fetchPostComments(ctx, i.post_urn);
        return { ok: true, count: c.length, with_email: c.filter((x) => /@/.test(x.text)).length };
      },
    },
  ],
});

// ---- Automation platforms ---------------------------------------------------------------------------------------------
keyed({
  id: "composio",
  name: "Composio",
  group: "Automation platforms",
  icon: "blocks",
  availability: "planned",
  verified: false,
  docsUrl: "https://docs.composio.dev",
  availabilityNote: "Two-way Composio arrives in Phase 6; the test endpoint is not yet verified.",
  description:
    "Call any of 2,000+ apps from automations, turn Composio triggers into Magnet triggers, and publish Magnet as a custom MCP.",
  modes: ["via_hris", "native"],
  defaultMode: "native",
  config: { baseUrl: z.string().trim().url().max(300).optional() },
  configLabels: { baseUrl: { label: "API address", placeholder: "https://backend.composio.dev" } },
  credentials: [secret("api_key", "API key")],
  request: (ctx) => ({
    url: `${String(cfg(ctx, "baseUrl") ?? "https://backend.composio.dev").replace(/\/$/, "")}/api/v3/auth_configs?limit=1`,
    init: { headers: { "x-api-key": ctx.credentials.api_key } },
    mask: [ctx.credentials.api_key],
  }),
  planned: [["execute_tool", "Run a Composio action", "Phase 6"]],
});
keyed({
  id: "power_automate",
  name: "Power Automate",
  group: "Automation platforms",
  icon: "workflow",
  availability: "planned",
  verified: true,
  availabilityNote:
    "Magnet can call a flow's HTTP address now. The downloadable flow template and custom connector arrive in Phase 6.",
  description: "Magnet calls a flow's HTTP trigger; a flow posts into Magnet's inbound webhook.",
  auth: "webhook_url",
  config: {},
  credentials: [
    secret("flow_url", "Flow HTTP address", "Includes its own signature; kept secret."),
  ],
  request: (ctx) => ({
    url: ctx.credentials.flow_url,
    init: {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "magnet.test" }),
    },
    mask: [ctx.credentials.flow_url],
  }),
  okMessage: "The flow answered.",
  planned: [["trigger_flow", "Trigger a flow", "Phase 6"]],
});
keyed({
  id: "zapier_make_n8n",
  name: "Zapier, Make and n8n",
  group: "Automation platforms",
  icon: "plug-zap",
  availability: "live",
  verified: true,
  description:
    "These tools use Magnet's REST API and webhooks. Create an API key in Developer settings and point them at /api/v1.",
  auth: "none",
  noCredentialsNeeded: true,
  credentials: [],
  request: () => ({
    ok: true,
    message:
      "Nothing to connect here. Use an API key from Developer settings and a webhook subscription.",
  }),
});

// ---- Data -------------------------------------------------------------------------------------------------------------
keyed({
  id: "excel_online",
  name: "Excel Online",
  group: "Data",
  icon: "file-spreadsheet",
  availability: "live",
  verified: true,
  dependsOn: ["microsoft_365"],
  availabilityNote:
    "Sync is built (import rows as candidates, export a pipeline snapshot). Uses the Microsoft 365 connection (Files.ReadWrite.All).",
  description:
    "Live Excel Online sync through Microsoft Graph. XLSX import and export need no connection.",
  config: {
    driveId: z.string().trim().max(200).optional(),
    driveItemId: z.string().trim().max(200).optional(),
  },
  configLabels: {
    driveId: {
      label: "Drive id",
      help: "The OneDrive or SharePoint drive that holds the workbook.",
    },
    driveItemId: { label: "Workbook id", help: "The OneDrive item id of the workbook." },
  },
  credentials: [],
  noCredentialsNeeded: true,
  actions: [
    {
      name: "read_rows",
      label: "Read rows",
      description:
        "Reads a worksheet through Microsoft Graph and shows the header and the first rows.",
      write: false,
      input: z.object({
        sheet_ref: z.string().max(300).optional(),
        tab: z.string().max(100).default("Sheet1"),
      }),
      async run(ctx, i: { sheet_ref?: string; tab: string }) {
        const { excelOnline } = await import("../../capture/sheets");
        const ms = await ctx.other("microsoft_365");
        const ref = i.sheet_ref || String(ctx.config.driveItemId ?? "");
        if (!ref) throw new Error("Set the workbook id first");
        const rows = await excelOnline(ms, String(ctx.config.driveId ?? "") || undefined).read(
          ref,
          i.tab,
        );
        return {
          rows: Math.max(0, rows.length - 1),
          header: rows[0] ?? [],
          sample: rows.slice(1, 4),
        };
      },
    },
  ],
  request: () => ({ ok: true, message: "ok" }),
});
keyed({
  id: "google_sheets",
  name: "Google Sheets",
  group: "Data",
  icon: "table",
  availability: "live",
  verified: true,
  dependsOn: ["google_workspace"],
  availabilityNote:
    "Sync is built (import rows as candidates, export a pipeline snapshot). Uses the Google Workspace connection.",
  description: "Read and write rows in a Google Sheet through the Google Workspace connection.",
  config: { spreadsheetId: z.string().trim().max(200).optional() },
  configLabels: { spreadsheetId: { label: "Spreadsheet id" } },
  credentials: [],
  noCredentialsNeeded: true,
  actions: [
    {
      name: "read_rows",
      label: "Read rows",
      description: "Reads a tab of a Google Sheet and shows the header and the first rows.",
      write: false,
      input: z.object({
        sheet_ref: z.string().max(300).optional(),
        tab: z.string().max(100).default("Sheet1"),
      }),
      async run(ctx, i: { sheet_ref?: string; tab: string }) {
        const { googleSheets } = await import("../../capture/sheets");
        const g = await ctx.other("google_workspace");
        const ref = i.sheet_ref || String(ctx.config.spreadsheetId ?? "");
        if (!ref) throw new Error("Set the spreadsheet id first");
        const rows = await googleSheets(g).read(ref, i.tab);
        return {
          rows: Math.max(0, rows.length - 1),
          header: rows[0] ?? [],
          sample: rows.slice(1, 4),
        };
      },
    },
  ],
  request: () => ({ ok: true, message: "ok" }),
});
keyed({
  id: "lms",
  name: "LMS",
  group: "HRIS and LMS",
  icon: "graduation-cap",
  availability: "planned",
  verified: false,
  availabilityNote:
    "Learners as candidates, interview rooms and recordings arrive in Phase 3 and 7; the health path is set by you until verified.",
  description: "Learners as candidates, LiveKit interview rooms, recordings and transcripts.",
  modes: ["native", "via_hris"],
  defaultMode: "native",
  config: {
    baseUrl: z.string().trim().url().max(300).optional(),
    healthPath: z.string().trim().max(100).optional(),
    roomsPath: z.string().trim().max(100).optional(),
    transcriptsPath: z.string().trim().max(100).optional(),
  },
  configLabels: {
    baseUrl: { label: "LMS address" },
    healthPath: { label: "Health path", placeholder: "/api/health" },
    roomsPath: {
      label: "Interview rooms path",
      help: "Where Magnet creates a live room. Not verified: set it once the LMS team confirms the endpoint (docs/requests/lms-for-magnet.md).",
    },
    transcriptsPath: {
      label: "Transcripts path",
      help: "Where Magnet reads an interview room's transcript (same data as the LMS tools list_transcripts and transcripts_fetch). Not verified: set it once the LMS team confirms it.",
      placeholder: "/api/transcripts",
    },
  },
  credentials: [secret("api_key", "API key")],
  request: (ctx) =>
    cfg<string>(ctx, "baseUrl")
      ? {
          url: `${String(cfg(ctx, "baseUrl")).replace(/\/$/, "")}${cfg(ctx, "healthPath") ?? "/api/health"}`,
          init: bearer(ctx.credentials.api_key),
          mask: [ctx.credentials.api_key],
        }
      : notSet("LMS address"),
  planned: [["list_learners", "List learners", "Phase 7"]],
});
registerConnector({
  id: "distribution_engine",
  name: "Own distribution engine",
  group: "Job boards",
  icon: "share-2",
  availability: "planned",
  endpointsVerified: true,
  availabilityNote:
    "The board catalogue and posting modes arrive in Phases 1 and 7. No partner contracts needed.",
  description:
    "Magnet's own catalogue of 100+ job channels (API, feed, assisted, browser and inbox modes). No paid multiposting.",
  auth: "internal",
  noCredentialsNeeded: true,
  configSchema: z.object({}),
  credentials: [],
  actions: [plannedAction("publish_job", "Post a job to a channel", "Phase 7")],
  async test() {
    return { ok: true, message: "The catalogue is built in. Channels are added in later phases." };
  },
});
