/**
 * Part B of the navigation work: journey pill state, the map model per role, the journey strip on every staff route and the detail view
 * of every feature. Server renders React with the router and the data hooks stubbed; no browser, no database.
 */
import { createElement as h, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

let currentPath = "/jobs";
vi.mock("@tanstack/react-router", () => {
  const Link = ({ to, params, children, className }: Record<string, unknown>) => {
    const href = String(to).replace(/\$(\w+)/g, (_m, k) =>
      String((params as Record<string, string>)?.[k] ?? k),
    );
    return h("a", { href, className, "data-link": "1" }, children as ReactNode);
  };
  return {
    Link,
    useNavigate: () => () => undefined,
    useRouter: () => ({ history: { back: () => undefined } }),
    useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
      select({ location: { pathname: currentPath, href: currentPath } }),
    useSearch: () => ({}),
  };
});
let roles: string[] = ["recruiter"];
vi.mock("@/lib/session", () => ({
  useSession: () => ({
    data: {
      user: {
        id: "u1",
        name: "Asha Rao",
        email: "a@example.com",
        workspaceId: "w",
        workspaceName: "Test",
        roles,
      },
      devLogin: true,
    },
  }),
  SESSION_KEY: ["session"],
  initials: () => "AR",
}));
vi.mock("@/components/nav/useHomeCounts", () => ({
  useHomeCounts: () => ({
    applicationsToReview: 14,
    tasksDue: 2,
    jobsOpen: 1,
    feedbackDue: 3,
    interviewsToday: 1,
    approvalsWaiting: 1,
    offersWaiting: 2,
  }),
}));

import { FEATURES, JOURNEYS, detailOf, findFeature, hasAccess, canSee } from "@/lib/hubs";
import {
  nextStep,
  pillModel,
  readProgress,
  startJourney,
  stepAfterNavigation,
  writeProgress,
} from "@/lib/journey-progress";
import { mapModelFor, searchMap } from "@/lib/map-model";
import { inferStep, nextBestAction, stripExcluded, stripFeature } from "@/lib/strip";
import { journeysForRoles, roleProgress, ROLE_JOURNEYS, type HomeData } from "@/lib/home-journeys";
import { ROLE_LIST } from "@/lib/hubs";
import { FeatureStrip } from "@/components/feature/FeatureStrip";
import { FeatureDetailBody } from "@/components/feature/FeatureDetailBody";
import { FeatureDetailPage } from "@/components/feature/FeatureDetailPage";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
    dispatchEvent: () => true,
  };
  (globalThis as unknown as { CustomEvent: unknown }).CustomEvent = class {
    constructor(public type: string) {}
  };
});

const sessionOf = (r: string) => ({ user: { roles: [r] } });

describe("detail text completeness", () => {
  const staffAndPublic = FEATURES.filter((f) => !f.hubPage);
  it("every non-hub feature has who, 3+ tips, 2+ mistakes, data, related ids", () => {
    expect(staffAndPublic.length).toBeGreaterThanOrEqual(75);
    for (const f of staffAndPublic) {
      const d = detailOf(f.id);
      expect(d, `${f.id} detail`).toBeTruthy();
      expect(d!.who.split(/\s+/).length, `${f.id} who`).toBeGreaterThanOrEqual(8);
      expect(d!.tips.length, `${f.id} tips`).toBeGreaterThanOrEqual(3);
      expect(d!.mistakes.length, `${f.id} mistakes`).toBeGreaterThanOrEqual(2);
      expect(d!.creates.length, `${f.id} creates`).toBeGreaterThanOrEqual(1);
      expect(d!.reads.length, `${f.id} reads`).toBeGreaterThanOrEqual(1);
      expect((f.related ?? []).length, `${f.id} related`).toBeGreaterThanOrEqual(1);
      for (const t of [...d!.tips, ...d!.mistakes])
        expect(t.length, `${f.id} text`).toBeGreaterThan(25);
      expect(JSON.stringify(d).includes("—"), `${f.id} em dash`).toBe(false);
    }
  });
  it("no detail text for ids that do not exist", async () => {
    const { DETAILS } = await import("@/lib/hubs-data/details");
    for (const id of Object.keys(DETAILS))
      expect(
        FEATURES.some((f) => f.id === id),
        id,
      ).toBe(true);
  });
});

describe("journey pill state", () => {
  const j = JOURNEYS[0];
  it("starts on step 1, moves forward when a later step page opens, never back", () => {
    const first = j.steps[0].where;
    expect(startJourney("u1", j.id)).toBe(first);
    expect(readProgress("u1")).toEqual({ journeyId: j.id, step: 0 });
    // find a later step with a page different from step 1
    const idx = j.steps.findIndex((s, i) => i > 0 && s.where.split("#")[0] !== first.split("#")[0]);
    const target = j.steps[idx].where.split("#")[0];
    const s = stepAfterNavigation(j, 0, target);
    expect(s).toBeGreaterThan(0);
    expect(stepAfterNavigation(j, s, first.split("#")[0])).toBe(s);
  });
  it("the label reads Journey: title, step n of m, with a next step", () => {
    writeProgress("u1", { journeyId: j.id, step: 2 });
    const m = pillModel(readProgress("u1"));
    expect(m!.label).toBe(`Journey: ${j.title}, step 3 of ${j.steps.length}`);
    expect(m!.next?.title).toBe(j.steps[3].title);
  });
  it("nextStep walks to the end and marks done; dismissed hides the pill", () => {
    startJourney("u1", j.id);
    let p = readProgress("u1")!;
    for (let i = 1; i < j.steps.length; i++) {
      expect(nextStep("u1", p)).toBe(j.steps[i].where);
      p = readProgress("u1")!;
    }
    expect(nextStep("u1", p)).toBeNull();
    expect(pillModel(readProgress("u1"))!.done).toBe(true);
    writeProgress("u1", { ...readProgress("u1")!, dismissed: true });
    expect(pillModel(readProgress("u1"))).toBeNull();
  });
  it("is per person and survives blocked storage", () => {
    startJourney("u1", j.id);
    expect(readProgress("u2")).toBeNull();
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {
          throw new Error("blocked");
        },
        removeItem: () => undefined,
      },
      dispatchEvent: () => true,
    };
    expect(readProgress("u1")).toBeNull();
    expect(() => writeProgress("u1", { journeyId: j.id, step: 1 })).not.toThrow();
  });
  it("ignores unknown journeys and bad data", () => {
    store.set("magnet.journey.v1.u1", "{oops");
    expect(readProgress("u1")).toBeNull();
    store.set("magnet.journey.v1.u1", JSON.stringify({ journeyId: "nope", step: 1 }));
    expect(readProgress("u1")).toBeNull();
  });
});

describe("map model per role", () => {
  it("shows only what each role can open, and every open feature is reachable", () => {
    for (const r of ROLE_LIST) {
      const m = mapModelFor(sessionOf(r));
      for (const hub of m.hubs)
        for (const s of hub.sections)
          for (const x of s.features) {
            expect(x.accessible, `${r} ${x.feature.id}`).toBe(true);
            expect(canSee(x.feature, sessionOf(r))).toBe(true);
          }
      expect(m.canShowAll).toBe(r === "magnet_admin");
    }
  });
  it("Show everything is for Magnet Admins only and greys what the role cannot open", () => {
    const rec = mapModelFor(sessionOf("recruiter"), true);
    expect(rec.canShowAll).toBe(false);
    expect(rec).toEqual(mapModelFor(sessionOf("recruiter"), false));
    const admin = mapModelFor(sessionOf("magnet_admin"), true);
    const all = admin.hubs.flatMap((x) => x.sections.flatMap((s) => s.features));
    expect(all.every((x) => x.whoCan.length > 0)).toBe(true);
    expect(all.length).toBeGreaterThanOrEqual(
      mapModelFor(sessionOf("magnet_admin")).hubs.reduce((a, x) => a + x.count, 0),
    );
  });
  it("viewers see fewer areas than admins and search finds actions and journeys", () => {
    const admin = mapModelFor(sessionOf("magnet_admin"));
    const viewer = mapModelFor(sessionOf("viewer"));
    expect(viewer.hubs.reduce((a, x) => a + x.count, 0)).toBeLessThan(
      admin.hubs.reduce((a, x) => a + x.count, 0),
    );
    const r = searchMap(admin, "book interview");
    expect(r.features.some((x) => x.feature.id === "interviews")).toBe(true);
    expect(searchMap(admin, "").features).toHaveLength(0);
    expect(searchMap(admin, "offer").journeys.length).toBeGreaterThan(0);
  });
});

describe("journey strip", () => {
  const staff = FEATURES.filter((f) => f.kind !== "public" && !f.hubPage);
  it("renders for every staff route it should, and not on excluded pages", () => {
    roles = ["magnet_admin"];
    let rendered = 0;
    for (const f of staff) {
      currentPath = f.route;
      const feature = stripFeature(f.route);
      if (!feature) {
        expect(f.status === "soon" || stripExcluded(f.route), `${f.id} ${f.route}`).toBe(true);
        expect(renderToString(h(FeatureStrip))).toBe("");
        continue;
      }
      const html = renderToString(h(FeatureStrip));
      expect(html, f.id).toContain("How this works");
      expect(html, f.id).toContain("Details");
      // every step of the owning feature is listed
      for (const s of feature.journey)
        expect(html, `${f.id} ${s.title}`).toContain(s.title.replace(/&/g, "&amp;"));
      rendered++;
    }
    expect(rendered).toBeGreaterThan(40);
  });
  it("is hidden on coming soon features, Home, hubs, the map and detail pages", () => {
    roles = ["magnet_admin"];
    for (const p of ["/", "/map", "/hub/hiring", "/feature/jobs", "/sources", "/automations"]) {
      currentPath = p;
      expect(renderToString(h(FeatureStrip)), p).toBe("");
    }
  });
  it("detail routes inside a feature still get the strip (job page, candidate page)", () => {
    roles = ["recruiter"];
    for (const p of ["/jobs/abc", "/candidates/xyz", "/offers/o1"]) {
      currentPath = p;
      expect(renderToString(h(FeatureStrip)), p).toContain("How this works");
    }
  });
  it("shows a next best action from live counts and highlights a step only when it is certain", () => {
    roles = ["recruiter"];
    currentPath = "/pipeline";
    const html = renderToString(h(FeatureStrip));
    expect(html).toContain("Score the 14 new applicants");
    const f = findFeature("/tasks")!;
    expect(nextBestAction(f, { tasksDue: 1 })!.text).toBe("Finish the 1 task due today");
    expect(nextBestAction(f, { tasksDue: 0 })).toBeNull();
    expect(nextBestAction(f, undefined)).toBeNull();
    const steps = [
      { title: "a", what: "x y z", where: "/a", tip: "tip tip" },
      { title: "b", what: "x y z", where: "/b", tip: "tip tip" },
    ];
    expect(inferStep(steps, "/b")).toBe(1);
    expect(inferStep(steps, "/c")).toBeNull();
    expect(inferStep([steps[0], { ...steps[0], title: "c" }], "/a")).toBeNull();
  });
});

describe("detail view", () => {
  it("renders for every feature id with steps, tips, mistakes and the journeys it is in", () => {
    roles = ["magnet_admin"];
    for (const f of FEATURES) {
      const html = renderToString(h(FeatureDetailPage, { id: f.id }));
      expect(html, f.id).toContain(f.verb.replace(/&/g, "&amp;"));
      expect(html, f.id).toContain("Step by step");
      if (!f.hubPage) {
        expect(html, f.id).toContain("Common mistakes");
        expect(html, f.id).toContain("Tips");
        expect(html, f.id).toContain("Who uses it");
      }
      if (f.status === "live" && f.kind !== "public")
        for (const s of f.journey.filter((x) => !x.where.includes("$")))
          expect(html, `${f.id}/${s.title}`).toContain("Go: ");
      if (f.tools.mcp[0]) expect(html, f.id).toContain(f.tools.mcp[0]);
    }
  });
  it("shows the roles that can open it and handles an unknown id", () => {
    roles = ["recruiter"];
    const f = FEATURES.find((x) => x.id === "jobs")!;
    const html = renderToString(h(FeatureDetailBody, { feature: f }));
    expect(html).toContain("Roles that can open it");
    expect(html).toContain("Recruiter");
    expect(renderToString(h(FeatureDetailPage, { id: "nope" }))).toContain("No such feature");
    expect(hasAccess(["viewer"], f.access)).toBeDefined();
  });
});

describe("Home journeys by role", () => {
  const empty: HomeData = {
    jobsOpen: 0,
    candidates: 0,
    applicationsToReview: 0,
    interviewsToday: 0,
    feedbackDue: 0,
    tasksDue: 0,
    approvalsWaiting: 0,
    offersWaiting: 0,
  };
  const full: HomeData = {
    ...empty,
    jobsOpen: 2,
    candidates: 30,
    progress: {
      requisitionsTotal: 1,
      jobsTotal: 2,
      jobsPublished: 2,
      applicationsTotal: 30,
      applicationsScored: 25,
      interviewsTotal: 4,
      scorecardsTotal: 3,
      offersTotal: 1,
      connectorsOn: 3,
      teamSize: 5,
      formsTotal: 1,
    },
  };
  it("has a card for each of the 7 roles with 3 to 6 steps that link to real features", () => {
    expect(ROLE_JOURNEYS.map((x) => x.role).sort()).toEqual([...ROLE_LIST].sort());
    for (const j of ROLE_JOURNEYS) {
      expect(j.steps.length).toBeGreaterThanOrEqual(3);
      for (const s of j.steps) {
        expect(
          FEATURES.some((f) => f.id === s.feature),
          `${j.role} ${s.feature}`,
        ).toBe(true);
        expect(findFeature(s.to), `${j.role} ${s.to}`).toBeTruthy();
      }
    }
  });
  it("progress comes from the data", () => {
    const rec = journeysForRoles(["recruiter"])[0];
    expect(roleProgress(rec, empty)).toEqual({ done: 0, total: 6, nextIndex: 0 });
    expect(roleProgress(rec, full).done).toBe(6);
    expect(
      roleProgress(rec, {
        ...empty,
        jobsOpen: 1,
        progress: {
          ...full.progress!,
          jobsPublished: 0,
          applicationsTotal: 0,
          applicationsScored: 0,
          interviewsTotal: 0,
          offersTotal: 0,
        },
      }).nextIndex,
    ).toBe(1);
    expect(roleProgress(rec, undefined).done).toBe(0);
    expect(journeysForRoles(["recruiter", "magnet_admin"])).toHaveLength(2);
  });
  it("no stale phase copy on Home", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../src/routes/_app/index.tsx", import.meta.url), "utf8");
    expect(src.includes("arrives in Phase")).toBe(false);
    expect(src.includes("Getting started")).toBe(false);
  });
});
