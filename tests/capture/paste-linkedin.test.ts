/* eslint-disable @typescript-eslint/no-explicit-any */
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { applicationAttribution, candidates, captureEvents } from "../../src/server/db/schema";
import { commitPaste, parsePaste, previewPaste } from "../../src/server/capture/paste";
import {
  captureLinkedinComments,
  linkedinStatus,
  pollLinkedinComments,
  shareKit,
  sharePost,
} from "../../src/server/capture/linkedin";
import { listDrafts } from "../../src/server/capture/drafts";
import { setConfig } from "../../src/server/capture/settings";
import { enableConnector, fx, installFetch, ready, RESUME, type Ready } from "./_kit";
import { saveSettings } from "../../src/server/connectors/instance";
import { sql } from "drizzle-orm";

const t = setupTestDb("capture");
let R: Ready;
beforeAll(async () => {
  R = await ready(t, { meta: false });
});
afterEach(() => vi.unstubAllGlobals());

describe("paste parsing", () => {
  it("reads many name, email, phone lines", () => {
    const { entries } = parsePaste(
      "Asha Rao, asha.rao@example.test, +91 98765 11111\nBala Iyer <bala.iyer@example.test>\nCharu - charu.d@example.test - 98765 22222\n",
    );
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      mode: "line",
      fullName: "Asha Rao",
      email: "asha.rao@example.test",
      phone: "+919876511111",
    });
    expect(entries[1]).toMatchObject({ fullName: "Bala Iyer", email: "bala.iyer@example.test" });
    expect(entries[2].email).toBe("charu.d@example.test");
    expect(entries[2].fullName).toBe("Charu");
  });
  it("splits resumes on --- and treats one block as one profile", () => {
    const text = `${RESUME("Dina Shah", "dina.shah@example.test")}\n---\n${RESUME("Eli Roy", "eli.roy@example.test")}`;
    const { entries } = parsePaste(text);
    expect(entries.map((e) => e.mode)).toEqual(["resume", "resume"]);
    expect(entries.map((e) => e.email)).toEqual(["dina.shah@example.test", "eli.roy@example.test"]);
    expect(parsePaste(RESUME("Fay Lal", "fay.lal@example.test").toString()).entries).toHaveLength(
      1,
    );
    expect(parsePaste("   \n  ").entries).toEqual([]);
    expect(parsePaste("x".repeat(600_000)).truncated).toBe(true);
  });
  it("finds a LinkedIn link and warns when there is no contact", () => {
    const e = parsePaste("Gita Pal\nlinkedin.com/in/gita-pal\nProduct designer for six years")
      .entries[0];
    expect(e.linkedin).toContain("linkedin.com/in/gita-pal");
    expect(e.problems.join()).toMatch(/No email or phone/);
  });
});

const WEB = { viaSession: true };

describe("paste capture", () => {
  it("previews without saving, then saves only after consent is confirmed and shows each result", async () => {
    const text =
      "Hema Nair, hema.nair@example.test, +91 98765 33333\nIndu Rao, indu.rao@example.test";
    const p = await previewPaste(R.P.recruiter, { text, source: "paste" });
    expect(p.count).toBe(2);
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.channel, "paste")),
    ).toHaveLength(0);
    await expect(
      commitPaste(
        R.P.recruiter,
        {
          text,
          source: "paste",
          jobId: R.job.id,
          consentConfirmed: false,
        },
        false,
        WEB,
      ),
    ).rejects.toThrow(/agreed/);
    expect(
      await commitPaste(
        R.P.recruiter,
        { text, source: "paste", jobId: R.job.id, consentConfirmed: true },
        true,
      ),
    ).toMatchObject({ dry_run: true, count: 2 });
    const r = (await commitPaste(
      R.P.recruiter,
      {
        text,
        source: "paste",
        jobId: R.job.id,
        consentConfirmed: true,
      },
      false,
      WEB,
    )) as any;
    expect(r.saved).toBe(2);
    const [c] = await t.db.select().from(candidates).where(eq(candidates.fullName, "Hema Nair"));
    expect(c.submittedBy).toBeNull();
    const again = (await commitPaste(
      R.P.recruiter,
      {
        text,
        source: "paste",
        jobId: R.job.id,
        consentConfirmed: true,
      },
      false,
      WEB,
    )) as any;
    expect(again.saved).toBe(0); // the same paste twice changes nothing
    expect(
      await t.db.select().from(candidates).where(eq(candidates.fullName, "Hema Nair")),
    ).toHaveLength(1);
  });
  it("saves a pasted resume through the same intake and only recruiters may paste", async () => {
    const r = (await commitPaste(
      R.P.recruiter,
      {
        text: RESUME("Jaya Kumar", "jaya.kumar@example.test").toString(),
        source: "paste",
        poolId: null,
        jobId: null,
        consentConfirmed: true,
      },
      false,
      WEB,
    )) as any;
    expect(r.saved).toBe(1);
    await expect(
      previewPaste(R.P.viewer, { text: "A B, a.b@example.test", source: "paste" }),
    ).rejects.toThrow();
  });
});

describe("LinkedIn", () => {
  it("says 'waiting for LinkedIn access' until the grant includes the scope, then switches on by itself", async () => {
    await enableConnector(t, "linkedin", {
      config: { clientId: "li-client", organizationId: "555" },
      credentials: { access_token: "li-token-0123456789" },
    });
    let st = await linkedinStatus(t.db, t.workspaceId);
    expect(st.comment_capture).toMatchObject({ active: false, scope_granted: false });
    expect(st.comment_capture.note).toMatch(/Waiting for LinkedIn access/);
    expect(st.scopes.find((s) => s.scope === "r_organization_social")).toMatchObject({
      granted: false,
      needs_approval: true,
    });
    expect(st.sharing.available).toBe(false);
    const polled = await pollLinkedinComments(t.db, t.workspaceId);
    expect(polled).toMatchObject({ active: false, recorded: 0 });
    // LinkedIn grants the scope, the flag is on
    await t.db.execute(
      sql`update connectors set scopes_granted = '["w_member_social","r_organization_social"]'::jsonb where type = 'linkedin'`,
    );
    await saveSettings(
      t.db,
      t.workspaceId,
      "linkedin",
      { userId: null, label: "t" },
      { config: { commentCapture: "on" } },
    );
    st = await linkedinStatus(t.db, t.workspaceId);
    expect(st.comment_capture.active).toBe(true);
    expect(st.sharing).toMatchObject({ available: true, as: "member" });
  });
  it("reads page post comments through the adapter, keeps those with an email, drafts a welcome and sends nothing", async () => {
    await setConfig(t.db, t.workspaceId, "linkedin", {
      posts: [{ urn: "urn:li:activity:111", label: "Backend post", jobId: R.job.id }],
    });
    const log = installFetch([
      {
        test: /api\.linkedin\.com\/rest\/socialActions\/.*comments/,
        respond: () => fx("linkedin-comments.json"),
      },
    ]);
    const r = (await pollLinkedinComments(t.db, t.workspaceId)) as any;
    expect(r).toMatchObject({ active: true, posts: 1, recorded: 1 });
    expect(log.calls[0].headers["linkedin-version"]).toBeTruthy();
    expect(log.calls[0].headers.authorization).toMatch(/^Bearer /);
    const [e] = await t.db
      .select()
      .from(captureEvents)
      .where(eq(captureEvents.channel, "linkedin"));
    expect(e.status).toBe("done");
    const [c] = await t.db.select().from(candidates).where(eq(candidates.id, e.candidateId!));
    expect(c.fullName).toBe("Rhea Das"); // from the address; a person checks it in Review
    const att = await t.db
      .select()
      .from(applicationAttribution)
      .where(eq(applicationAttribution.applicationId, (e.result as any).application_id));
    expect(att[0]).toMatchObject({ sourceKey: "linkedin_comment", campaign: "comment" });
    const d = (await listDrafts(R.P.recruiter, "draft")).find(
      (x) => x.template === "linkedin_comment_welcome",
    )!;
    expect(d.channel).toBe("email");
    expect(d.body).toMatch(/reply STOP/);
    expect(d.body).toMatch(/\/j\/.*src=linkedin/);
    const again = (await pollLinkedinComments(t.db, t.workspaceId)) as any;
    expect(again.recorded).toBe(0);
  });
  it("comments without an address are only counted, and a paste of a personal post's comments works", async () => {
    const r = await captureLinkedinComments(
      t.db,
      t.workspaceId,
      [
        { id: "a", text: "Great!" },
        { id: "b", text: "me too" },
      ],
      { jobId: null, via: "paste" },
    );
    expect(r).toMatchObject({ recorded: 0, skipped: 2 });
    const p = (await commitPaste(
      R.P.recruiter,
      {
        text: "Kiran Joshi kiran.joshi@example.test\nLata Mehra lata.mehra@example.test",
        source: "linkedin_comment",
        jobId: R.job.id,
        consentConfirmed: true,
      },
      false,
      WEB,
    )) as any;
    expect(p.saved).toBe(2);
    const [c] = await t.db.select().from(candidates).where(eq(candidates.fullName, "Kiran Joshi"));
    expect(c).toBeTruthy();
  });
  it("builds a share kit with a tracked link, the apply address and LinkedIn's share window, and posts nothing", async () => {
    const log = installFetch([]);
    const kit = await shareKit(R.P.recruiter, R.job.id, "diwali");
    expect(kit.link.url).toMatch(/\/j\/.+\?src=linkedin&cmp=diwali/);
    expect(kit.link.apply_email).toMatch(/^jobs\+job-\d+-linkedin@/);
    expect(kit.text.long).toContain(kit.link.url);
    expect(kit.share_window_url).toContain("linkedin.com/sharing/share-offsite/?url=");
    expect(kit.link.qr_svg).toContain("<svg");
    expect(log.calls).toHaveLength(0);
    await expect(shareKit(R.P.viewer, R.job.id)).rejects.toThrow();
  });
  it("posting goes through the connector: dry run shows the request, a real post needs the permission", async () => {
    installFetch([
      {
        test: /api\.linkedin\.com\/rest\/posts/,
        method: "POST",
        respond: () =>
          new Response("", { status: 201, headers: { "x-restli-id": "urn:li:share:1" } }),
      },
    ]);
    const dry = (await sharePost(R.P.admin, R.job.id, { as: "member" }, true)) as any;
    expect(dry).toMatchObject({ dry_run: true });
    expect(dry.request.author).toMatch(/^urn:li:person:/);
    expect(dry.request.commentary).toContain("/j/");
    const real = (await sharePost(R.P.admin, R.job.id, { as: "member" }, false)) as any;
    expect(real).toMatchObject({ posted: true, post_id: "urn:li:share:1" });
    await expect(sharePost(R.P.admin, R.job.id, { as: "organization" }, true)).rejects.toThrow(
      /w_organization_social/,
    );
    await expect(sharePost(R.P.recruiter, R.job.id, {}, true)).rejects.toThrow();
  });
});
