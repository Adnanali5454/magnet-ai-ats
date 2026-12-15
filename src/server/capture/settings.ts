/** Per-channel settings (what a person sets) and state (cursors the code keeps). Stored in capture_channels. */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { captureChannels } from "../db/schema";
import { decryptText, encryptText } from "../security/crypto";
import type { Channel } from "./common";

const id = z.string().uuid();
const addr = z.string().trim().toLowerCase().email().max(200);

export const MailboxConfig = z.object({
  provider: z.enum(["microsoft", "google"]).default("microsoft"),
  /** the shared mailbox that receives applications; per-job aliases are <prefix>+<job code>@<domain> */
  mailbox: addr.optional(),
  aliasPrefix: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{1,30}$/)
    .default("jobs"),
  aliasDomain: z.string().trim().toLowerCase().max(100).optional(),
  defaultJobId: id.nullable().optional(),
  defaultPoolId: id.nullable().optional(),
  /** staff who forward resumes: their own domain(s). Forwarded mail from these senders is read as a forward. */
  staffDomains: z.array(z.string().trim().toLowerCase().max(100)).max(10).default([]),
  blockedSenders: z.array(z.string().trim().toLowerCase().max(200)).max(200).default([]),
  maxPerSenderPerHour: z.number().int().min(1).max(100).default(5),
  /** global cap for the whole mailbox per hour, and per sender domain (free mail providers are exempt from the domain cap). Alerts when hit. */
  maxPerHour: z.number().int().min(10).max(5000).default(300),
  maxPerDomainPerHour: z.number().int().min(1).max(500).default(40),
  maxAttachments: z.number().int().min(1).max(10).default(3),
  /** also treat a long message body without attachment as a resume text */
  bodyAsResume: z.boolean().default(false),
});
export type MailboxConfig = z.infer<typeof MailboxConfig>;

export const MetaFormConfig = z.object({
  name: z.string().max(120).optional(),
  jobId: id.nullable().optional(),
  poolId: id.nullable().optional(),
  campaign: z.string().max(60).optional(),
  /** Meta question name -> candidate field. Unlisted questions become answers shown on the application. */
  mapping: z.record(z.string().max(80), z.string().max(40)).default({}),
});
export const MetaConfig = z.object({
  defaultJobId: id.nullable().optional(),
  defaultPoolId: id.nullable().optional(),
  adsLive: z.boolean().default(false),
  noLeadAlertHours: z.number().min(0.1).max(168).default(24),
  forms: z.record(z.string().max(40), MetaFormConfig).default({}),
});
export type MetaConfig = z.infer<typeof MetaConfig>;

export const LinkedinConfig = z.object({
  /** page posts to read comments from: the post URN, a label and the job the comment asks about */
  posts: z
    .array(
      z.object({
        urn: z.string().max(200),
        label: z.string().max(120).default(""),
        jobId: id.nullable().optional(),
        applyLink: z.string().url().max(500).optional(),
      }),
    )
    .max(50)
    .default([]),
});
export type LinkedinConfig = z.infer<typeof LinkedinConfig>;

export const WhatsappConfig = z.object({
  defaultJobId: id.nullable().optional(),
  defaultPoolId: id.nullable().optional(),
  /** the sender number candidates write to, shown in the share kit */
  number: z.string().max(20).optional(),
  keyword: z.string().max(30).default("CV"),
});
export type WhatsappConfig = z.infer<typeof WhatsappConfig>;

const SCHEMAS = {
  mailbox: MailboxConfig,
  meta: MetaConfig,
  linkedin: LinkedinConfig,
  whatsapp: WhatsappConfig,
  paste: z.object({}).passthrough(),
  sheets: z.object({}).passthrough(),
} satisfies Record<Channel, z.ZodType>;

export type ChannelRow = typeof captureChannels.$inferSelect;

export async function channelRow(db: Db, workspaceId: string, channel: Channel) {
  const [r] = await db
    .select()
    .from(captureChannels)
    .where(and(eq(captureChannels.workspaceId, workspaceId), eq(captureChannels.channel, channel)));
  return r;
}

export async function getConfig<C extends Channel>(
  db: Db,
  workspaceId: string,
  channel: C,
): Promise<z.output<(typeof SCHEMAS)[C]>> {
  const r = await channelRow(db, workspaceId, channel);
  return SCHEMAS[channel].parse(r?.config ?? {}) as z.output<(typeof SCHEMAS)[C]>;
}

export async function setConfig(
  db: Db,
  workspaceId: string,
  channel: Channel,
  input: unknown,
  enabled?: boolean,
) {
  const config = SCHEMAS[channel].parse(input ?? {});
  await db
    .insert(captureChannels)
    .values({ workspaceId, channel, config, ...(enabled === undefined ? {} : { enabled }) })
    .onConflictDoUpdate({
      target: [captureChannels.workspaceId, captureChannels.channel],
      set: { config, ...(enabled === undefined ? {} : { enabled }), updatedAt: new Date() },
    });
  return config;
}

export async function getState(db: Db, workspaceId: string, channel: Channel) {
  return ((await channelRow(db, workspaceId, channel))?.state ?? {}) as Record<string, unknown>;
}

export async function patchState(
  db: Db,
  workspaceId: string,
  channel: Channel,
  patch: Record<string, unknown>,
) {
  const state = { ...(await getState(db, workspaceId, channel)), ...patch };
  await db
    .insert(captureChannels)
    .values({ workspaceId, channel, state })
    .onConflictDoUpdate({
      target: [captureChannels.workspaceId, captureChannels.channel],
      set: { state, updatedAt: new Date() },
    });
  return state;
}

const secretAad = (workspaceId: string, channel: Channel, key: string) =>
  `capture_channel:${workspaceId}:${channel}:${key}`;

/** Small secrets the code makes itself (a push notification secret). Encrypted in the state column; never returned by any API. */
export async function setSecretState(
  db: Db,
  workspaceId: string,
  channel: Channel,
  key: string,
  value: string,
) {
  await patchState(db, workspaceId, channel, {
    [`${key}Enc`]: encryptText(value, secretAad(workspaceId, channel, key)),
  });
}
export async function getSecretState(
  db: Db,
  workspaceId: string,
  channel: Channel,
  key: string,
): Promise<string | null> {
  const v = (await getState(db, workspaceId, channel))[`${key}Enc`];
  if (typeof v !== "string") return null;
  try {
    return decryptText(v, secretAad(workspaceId, channel, key));
  } catch {
    return null;
  }
}
