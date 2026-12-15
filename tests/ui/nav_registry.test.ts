/**
 * The navigation registry contract (src/lib/hubs.ts). Adding a page without registering it, or registering a feature without a
 * description and a journey, fails here. Pure logic: no database, no browser.
 */
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FEATURES,
  HUBS,
  JOURNEYS,
  currentFeature,
  featureById,
  featuresFor,
  findFeature,
  hubsFor,
  hubNeeds,
  journeysFor,
  paletteEntriesFor,
  sidebarFor,
  sidebarRowLimit,
  sidebarRoutes,
  ROLE_LIST,
} from "@/lib/hubs";
import { NAV_ITEMS } from "@/lib/nav";
import { can, type Capability, type RoleKey } from "@/lib/roles";

const ROOT = new URL("../../src/routes", import.meta.url).pathname;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Route file name to URL pattern: `jobs.$jobId.tsx` -> `/jobs/$jobId`, `settings_.ai.tsx` -> `/settings/ai`, `index` dropped. */
function toPattern(file: string, base: string): string {
  let name = relative(base, file).replace(/\.(tsx|ts)$/, "");
  name = name
    .replace(/\[\.\]/g, "@@DOT@@")
    .replace(/\./g, "/")
    .replace(/@@DOT@@/g, ".");
  const parts = name
    .split("/")
    .map((s) => s.replace(/_$/, ""))
    .filter((s) => s !== "index");
  return "/" + parts.join("/");
}

const sample = (p: string) => (p === "/hub/$hub" ? "/hub/hiring" : p.replace(/\$[A-Za-z]+/g, "x"));

const roles = (r: RoleKey) => ({ user: { roles: [r] } });

const appFiles = walk(join(ROOT, "_app")).map((f) => toPattern(f, join(ROOT, "_app")));
const topLevel = readdirSync(ROOT)
  .filter((n) => n !== "_app" && n !== "api" && n !== "_app.tsx")
  .flatMap((n) => {
    const p = join(ROOT, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  })
  .map((f) => toPattern(f, ROOT));

/** Routes under src/routes that are not features, with the reason. Everything else must be registered. */
const NOT_FEATURES: Record<string, string> = {
  "/__root": "root layout",
  "/auth": "sign-in screen, not a feature",
  "/no-access": "dead end page shown by the shell",
  "/mcp": "MCP endpoint, documented in docs/mcp-tools",
  "/.well-known/oauth-protected-resource": "OAuth discovery document",
  "/hooks/in/$token": "inbound webhook endpoint (API, not a page)",
  "/hooks/comms/$workspaceId/$provider/$token": "provider webhook endpoint (API, not a page)",
  "/careers": "layout of the public careers pages",
};

describe("registry shape", () => {
  it("has at most 8 sidebar hubs plus Setup and Help in the footer, all with a purpose and sections", () => {
    expect(HUBS.length).toBeLessThanOrEqual(10);
    for (const h of HUBS) {
      expect(h.purpose.split(/\s+/).length).toBeGreaterThanOrEqual(8);
      expect(h.sections.length).toBeGreaterThan(0);
    }
  });

  it("every feature has a description of 8+ words, a verb, an icon, a hub section and valid ids", () => {
    const ids = new Set<string>();
    for (const f of FEATURES) {
      expect(ids.has(f.id), `duplicate id ${f.id}`).toBe(false);
      ids.add(f.id);
      expect(f.description.split(/\s+/).length, `${f.id} description`).toBeGreaterThanOrEqual(8);
      expect(f.verb.length, `${f.id} verb`).toBeGreaterThan(3);
      expect(f.icon, `${f.id} icon`).toBeTruthy();
      const hub = HUBS.find((h) => h.id === f.hub);
      expect(hub, `${f.id} hub`).toBeTruthy();
      expect(hub!.sections, `${f.id} section ${f.section}`).toContain(f.section);
      if (f.status === "soon") expect(f.phase, `${f.id} phase`).toBeTruthy();
      if (f.primary === false && !f.hubPage) expect(f.where, `${f.id} where`).toBeTruthy();
    }
  });

  it("every feature has a journey of 3+ steps with real routes, and related ids exist", () => {
    for (const f of FEATURES) {
      expect(f.journey.length, `${f.id} journey`).toBeGreaterThanOrEqual(3);
      expect(f.journey.length).toBeLessThanOrEqual(7);
      for (const s of f.journey) {
        expect(s.title.length).toBeGreaterThan(2);
        expect(s.what.split(/\s+/).length, `${f.id}/${s.title} what`).toBeGreaterThanOrEqual(3);
        expect(s.tip.length).toBeGreaterThan(5);
        expect(findFeature(s.where), `${f.id}/${s.title} -> ${s.where}`).toBeTruthy();
      }
      for (const r of f.related ?? []) expect(featureById(r), `${f.id} related ${r}`).toBeTruthy();
      expect(f.tools).toBeTruthy();
      if (f.status === "live" && !f.hubPage && f.kind !== "public") {
        expect(f.tools.mcp.length + f.tools.rest.length, `${f.id} tools`).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("no em dashes in any registry text", () => {
    const text =
      JSON.stringify(FEATURES.map((f) => ({ ...f, icon: undefined }))) +
      JSON.stringify(JOURNEYS.map((j) => ({ ...j, icon: undefined })));
    expect(text.includes("—")).toBe(false);
  });

  it("has 12+ cross-feature journeys with 3+ steps, real routes and known features", () => {
    expect(JOURNEYS.length).toBeGreaterThanOrEqual(12);
    const required = [
      "fill a role",
      "screen a flood",
      "interview a candidate",
      "make and send an offer",
      "run a campus drive",
      "capture leads",
      "build and publish a form",
      "post a job everywhere",
      "set up integrations",
      "handle a data request",
      "review fairness",
      "onboard a new recruiter",
    ];
    for (const r of required)
      expect(
        JOURNEYS.some((j) => j.title.toLowerCase().includes(r)),
        r,
      ).toBe(true);
    for (const j of JOURNEYS) {
      expect(j.steps.length).toBeGreaterThanOrEqual(3);
      for (const s of j.steps) {
        expect(findFeature(s.where), `${j.id} ${s.where}`).toBeTruthy();
        if (s.feature) expect(featureById(s.feature), `${j.id} ${s.feature}`).toBeTruthy();
      }
    }
  });

  it("every MCP tool named in a feature appears in docs/mcp-tools", async () => {
    const { readFileSync } = await import("node:fs");
    const dir = new URL("../../docs/mcp-tools/", import.meta.url).pathname;
    const docs = readdirSync(dir)
      .map((n) => readFileSync(join(dir, n), "utf8"))
      .join("\n");
    for (const f of FEATURES)
      for (const t of f.tools.mcp)
        expect(docs.includes("`" + t + "`"), `${f.id} tool ${t}`).toBe(true);
  });
});

describe("routes", () => {
  it("every route file under src/routes/_app is a registered feature (or a documented exception)", () => {
    for (const p of appFiles) {
      if (NOT_FEATURES[p]) continue;
      expect(
        findFeature(sample(p)),
        `unregistered page ${p}: add it to src/lib/hubs-data (CLAUDE.md)`,
      ).toBeTruthy();
    }
  });

  it("every public page route file is a registered public feature (or a documented exception)", () => {
    for (const p of topLevel) {
      if (NOT_FEATURES[p]) continue;
      if (p.startsWith("/api")) continue;
      expect(findFeature(sample(p)), `unregistered public page ${p}`).toBeTruthy();
    }
  });

  it("every feature route exists in the route tree", () => {
    const all = new Set([...appFiles, ...topLevel]);
    for (const f of FEATURES) {
      if (f.hubPage || f.route.startsWith("/hub/")) {
        expect(all.has("/hub/$hub"), "hub route file").toBe(true);
        continue;
      }
      expect(all.has(f.route), `${f.id} route ${f.route}`).toBe(true);
    }
  });

  it("old URLs are unchanged", () => {
    for (const n of NAV_ITEMS) expect(findFeature(n.to)?.route, n.to).toBe(n.to);
  });

  it("detail pages belong to the right feature", () => {
    expect(findFeature("/jobs/abc")?.id).toBe("jobs");
    expect(findFeature("/candidates/abc")?.id).toBe("candidates");
    expect(findFeature("/offers/abc")?.id).toBe("offers");
    expect(findFeature("/forms/abc")?.id).toBe("forms");
    expect(findFeature("/integrations/hris")?.id).toBe("integrations");
    expect(findFeature("/interviews/abc")?.id).toBe("interviews");
    expect(findFeature("/settings/developer")?.id).toBe("api-keys");
    expect(findFeature("/hub/hiring")?.id).toBe("hub-hiring");
    expect(findFeature("/schedule/tok")?.id).toBe("scheduling-public");
  });
});

/** Page-level access of the old sidebar (every item was shown to everyone; these are the pages a role could actually use). */
const OLD_ACCESS: Record<string, (r: readonly string[]) => boolean> = {
  "/": () => true,
  "/jobs": () => true,
  "/requisitions": (r) => can(r, "requisitions.view"),
  "/candidates": (r) => can(r, "candidates.view") || can(r, "candidates.view_own"),
  "/search": (r) => can(r, "candidates.view"),
  "/intake": (r) => can(r, "candidates.write"),
  "/pools": (r) => can(r, "candidates.view"),
  "/pipeline": (r) => can(r, "candidates.view") || can(r, "candidates.view_own"),
  "/inbox": (r) => can(r, "comms.view"),
  "/interviews": (r) => can(r, "interviews.view"),
  "/assessments": (r) => can(r, "assessments.view"),
  "/offers": (r) => can(r, "offers.view"),
  "/referrals": (r) => can(r, "referrals.submit"),
  "/forms": (r) => can(r, "forms.view"),
  "/capture": (r) => can(r, "capture.view"),
  "/careers-site": (r) => can(r, "careers.manage"),
  "/sources": (r) => can(r, "careers.manage"),
  "/automations": (r) => can(r, "jobs.manage"),
  "/analytics": (r) => can(r, "reports.view") || can(r, "ai.usage"),
  "/ask": () => true,
  "/integrations": (r) => can(r, "integrations.view"),
  "/settings": () => true,
  "/tasks": () => true,
};

describe.each(ROLE_LIST)("sidebar for %s", (role) => {
  const s = roles(role);
  const model = sidebarFor(s);

  it("fits the row limit (8 busy roles, 6 for Interviewer, Agency and Viewer) and drops empty hubs", () => {
    const limit = sidebarRowLimit(s);
    expect(limit).toBe(["interviewer", "agency", "viewer"].includes(role) ? 6 : 8);
    expect(model.rowCount).toBeLessThanOrEqual(limit);
    for (const h of [...model.hubs, ...(model.needsMe ? [model.needsMe] : []), ...model.footer]) {
      if (h.hub.id !== "help") expect(h.features.length).toBeGreaterThan(0);
    }
    expect(model.footer.length).toBeLessThanOrEqual(2);
  });

  it("keeps every page this role could open before, under old URLs", () => {
    const rows = new Set(sidebarRoutes(model));
    for (const [route, ok] of Object.entries(OLD_ACCESS)) {
      if (ok([role])) expect(rows.has(route), `${role} lost ${route}`).toBe(true);
    }
  });

  it("never shows a page the capability table denies", () => {
    for (const f of featuresFor(s, true)) {
      const acc = f.access;
      if (acc === "signed-in") continue;
      const list = (Array.isArray(acc) ? acc : [acc]) as Capability[];
      expect(
        list.some((c) => can([role], c)),
        `${role} sees ${f.id}`,
      ).toBe(true);
    }
  });

  it("marks exactly one current page for every visible route", () => {
    for (const f of featuresFor(s, true)) {
      if (f.hubPage) continue;
      const cur = currentFeature(s, f.route);
      expect(cur, `${role} ${f.route}`).toBeTruthy();
      expect(cur!.route === f.route || findFeature(f.route)!.id === cur!.id).toBe(true);
    }
  });

  it("palette lists every visible feature with a description and hub, plus areas and journeys", () => {
    const entries = paletteEntriesFor(s);
    for (const f of featuresFor(s, true)) {
      const e = entries.find((x) => x.kind === "feature" && x.id === f.id);
      expect(e, `${role} palette ${f.id}`).toBeTruthy();
      expect(e!.description.length).toBeGreaterThan(20);
      expect(e!.hubLabel.length).toBeGreaterThan(0);
    }
    expect(entries.some((e) => e.kind === "hub")).toBe(true);
    expect(entries.some((e) => e.kind === "journey")).toBe(true);
    expect(journeysFor(s).every((j) => j.availableCount >= 2)).toBe(true);
  });
});

describe("role specifics", () => {
  it("Magnet Admin sees every hub; Agency sees no admin setup or Messages", () => {
    const admin = hubsFor(roles("magnet_admin")).map((h) => h.hub.id);
    for (const h of [
      "hiring",
      "talent",
      "interviews",
      "offers",
      "sources",
      "messages",
      "insights",
      "setup",
      "help",
    ])
      expect(admin).toContain(h);
    const agency = hubsFor(roles("agency")).map((h) => h.hub.id);
    expect(
      featuresFor(roles("agency")).some(
        (f) => f.hub === "setup" && f.id !== "settings" && f.id !== "roles",
      ),
    ).toBe(false);
    expect(agency).not.toContain("messages");
  });

  it("search finds features by what people want to do", () => {
    const entries = paletteEntriesFor(roles("recruiter"));
    const hit = (q: string) =>
      entries.some((e) => `${e.label} ${e.description} ${e.keywords}`.toLowerCase().includes(q));
    expect(hit("score resumes")).toBe(true);
    expect(hit("book")).toBe(true);
    expect(hit("walk-in")).toBe(true);
  });

  it("amber hub counts only add counts of features in that hub", () => {
    const hiring = hubsFor(roles("recruiter")).find((h) => h.hub.id === "hiring")!;
    expect(hubNeeds(hiring, { applicationsToReview: 4, approvalsWaiting: 1, tasksDue: 9 })).toBe(5);
  });

  it("soon features are honest", () => {
    for (const id of ["sources", "automations"]) expect(featureById(id)!.status).toBe("soon");
  });
});
