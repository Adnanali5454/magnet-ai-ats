/** Who may sign in and which Magnet roles a HRIS role gives. Both are settings, editable by a Magnet Admin in Settings > Sign-in. */
import type { Db } from "../db/client";
import { getSetting, setSetting } from "../services/settings";
import { ROLE_KEYS, isRoleKey, type RoleKey } from "@/lib/roles";

export const BRIDGE_ROLES = [
  "recruiter",
  "interviewer",
  "hr_user",
  "hr_manager",
  "system_manager",
  "hiring_manager",
  "employee",
] as const;
export type BridgeRole = (typeof BRIDGE_ROLES)[number];

export const BRIDGE_ROLE_LABELS: Record<BridgeRole, string> = {
  recruiter: "Recruiter",
  interviewer: "Interviewer",
  hr_user: "HR User",
  hr_manager: "HR Manager",
  system_manager: "System Manager",
  hiring_manager: "Hiring Manager (has a team)",
  employee: "Employee",
};

export type RoleMapping = Record<BridgeRole, RoleKey[]>;

/** Default mapping. Plain employees get no Magnet access until an admin decides otherwise. */
export const DEFAULT_ROLE_MAPPING: RoleMapping = {
  recruiter: ["recruiter"],
  interviewer: ["interviewer"],
  hr_user: ["coordinator"],
  hr_manager: ["recruiter"],
  system_manager: ["magnet_admin"],
  hiring_manager: ["hiring_manager"],
  employee: [],
};

export const DEFAULT_ALLOWED_DOMAINS = ["example.com"];
export const KEY_DOMAINS = "auth.allowed_domains";
export const KEY_MAPPING = "auth.role_mapping";

const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normaliseDomains(input: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const d = raw.trim().toLowerCase().replace(/^@/, "");
    if (!d) continue;
    if (!DOMAIN_RE.test(d)) throw new Error(`"${raw}" is not a valid domain`);
    out.add(d);
  }
  if (out.size === 0) throw new Error("Add at least one allowed domain");
  return [...out];
}

export async function getAllowedDomains(db: Db, workspaceId: string): Promise<string[]> {
  const v = await getSetting(db, workspaceId, KEY_DOMAINS);
  if (!v) return DEFAULT_ALLOWED_DOMAINS;
  try {
    const arr = JSON.parse(v);
    return Array.isArray(arr) && arr.length ? arr.map(String) : DEFAULT_ALLOWED_DOMAINS;
  } catch {
    return DEFAULT_ALLOWED_DOMAINS;
  }
}

export async function setAllowedDomains(
  db: Db,
  workspaceId: string,
  domains: readonly string[],
  userId?: string,
) {
  const clean = normaliseDomains(domains);
  await setSetting(db, workspaceId, KEY_DOMAINS, JSON.stringify(clean), { userId });
  return clean;
}

export const emailDomain = (email: string) => email.trim().toLowerCase().split("@")[1] ?? "";
export const domainAllowed = (email: string, domains: readonly string[]) =>
  domains.includes(emailDomain(email));

export function sanitiseMapping(input: unknown): RoleMapping {
  const out = {} as RoleMapping;
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  for (const br of BRIDGE_ROLES) {
    const v = src[br];
    if (v === undefined) {
      out[br] = DEFAULT_ROLE_MAPPING[br];
      continue;
    }
    if (!Array.isArray(v) || !v.every(isRoleKey)) throw new Error(`Bad role list for ${br}`);
    out[br] = ROLE_KEYS.filter((k) => (v as string[]).includes(k));
  }
  return out;
}

export async function getRoleMapping(db: Db, workspaceId: string): Promise<RoleMapping> {
  const v = await getSetting(db, workspaceId, KEY_MAPPING);
  if (!v) return DEFAULT_ROLE_MAPPING;
  try {
    return sanitiseMapping(JSON.parse(v));
  } catch {
    return DEFAULT_ROLE_MAPPING;
  }
}

export async function setRoleMapping(
  db: Db,
  workspaceId: string,
  mapping: unknown,
  userId?: string,
) {
  const clean = sanitiseMapping(mapping);
  await setSetting(db, workspaceId, KEY_MAPPING, JSON.stringify(clean), { userId });
  return clean;
}

/** Bridge roles to Magnet roles: union over the mapping, unknown bridge roles ignored, stable order. */
export function mapRoles(bridgeRoles: readonly string[], mapping: RoleMapping): RoleKey[] {
  const set = new Set<RoleKey>();
  for (const br of bridgeRoles) {
    const m = (mapping as Record<string, RoleKey[] | undefined>)[br];
    if (m) m.forEach((r) => set.add(r));
  }
  return ROLE_KEYS.filter((k) => set.has(k));
}
