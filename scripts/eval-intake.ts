/* eslint-disable @typescript-eslint/no-unused-expressions */
/**
 * Intake eval with a database (Phase 1 pass marks): (1) 500 generated mixed resumes through the whole pipeline (store, virus-scan hook, parse, AI extraction
 * with the Mock provider, dedupe, create, job routing) with 4 workers, wall time against the 10 minute mark; (2) duplicate detection precision and recall
 * on a set with known duplicates and look-alikes. Uses a throwaway local database (magnet_eval_intake). Run: npm run eval:intake
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { eq, inArray, sql } from "drizzle-orm";
import postgres from "postgres";
import { createDb } from "../src/server/db/client";
import { runMigrations } from "../src/server/db/migrate";
import { bootstrap, setUserRoles, upsertUser } from "../src/server/services/bootstrap";
import { candidates, duplicateReviews, intakeItems } from "../src/server/db/schema";
import { addFiles, createBatch } from "../src/server/intake/batches";
import { setJobQueue } from "../src/server/queue/service";
import { processItem } from "../src/server/intake/pipeline";
import { LocalDiskStorage, setStorage } from "../src/server/intake/storage";
import { FakeVirusScanner, setVirusScanner } from "../src/server/intake/virus";
import * as J from "../src/server/ats/jobs";
import type { Actor } from "../src/server/ats/ctx";
import { adminUrl, assertLocal } from "../tests/helpers/test-db";
import { FORMATS, LAYOUTS, makePersona, render, type Format } from "../tests/helpers/resume-gen";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.NODE_ENV = "test";
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 9).toString("base64");
process.env.SESSION_SECRET ??= Buffer.alloc(32, 5).toString("base64");
assertLocal(adminUrl());
const NAME = "magnet_eval_intake";
const admin = postgres(adminUrl(), { max: 1 });
await admin.unsafe(`drop database if exists ${NAME}`);
await admin.unsafe(`create database ${NAME}`);
await admin.end();
const u = new URL(adminUrl());
u.pathname = `/${NAME}`;
process.env.DATABASE_URL = u.toString();
const { db, sql: pg } = createDb(u.toString(), 8);
await runMigrations(db);
const ws = await bootstrap(db);
const user = await upsertUser(db, { email: "eval.admin@example.test", name: "Eval Admin" });
await setUserRoles(db, ws.id, user.id, ["magnet_admin"]);
const actor: Actor = {
  db,
  workspaceId: ws.id,
  userId: user.id,
  email: user.email,
  name: "Eval Admin",
  roles: ["magnet_admin"],
  label: "eval",
};
setStorage(new LocalDiskStorage(mkdtempSync(join(tmpdir(), "magnet-eval-"))));
setVirusScanner(new FakeVirusScanner());
const queued: string[] = [];
setJobQueue({
  enqueue: async (_n: string, p?: unknown) => (queued.push((p as { itemId: string }).itemId), "j"),
  schedule: async () => {},
});

async function drain(workers = 4) {
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let id = queued.shift(); id; id = queued.shift())
        await processItem(db, id).catch(() => undefined);
    }),
  );
}
const job = await J.createJob(actor, {
  title: "Operations Associate",
  team: "Ops",
  skillsMust: ["excel"],
  pipelineTemplate: "tech",
  description: "Run events.",
});
await J.approveDescription(actor, job.id);
await J.jobAction(actor, job.id, "publish");

// ---------------------------------------------------------------------------------------------------------------- 1. throughput
const N = 500;
const files = Array.from({ length: N }, (_, i) =>
  render(
    makePersona(1000, i),
    LAYOUTS[i % LAYOUTS.length],
    FORMATS[(i * 5 + Math.floor(i / 7)) % FORMATS.length] as Format,
    i,
  ),
);
const batch = await createBatch(actor, { name: "500 mixed", jobId: job.id });
const t0 = Date.now();
for (let i = 0; i < N; i += 25) {
  await addFiles(actor, batch.id, files.slice(i, i + 25));
  await drain();
}
const secs = (Date.now() - t0) / 1000;
const st = await db
  .select({ status: intakeItems.status, n: sql<number>`count(*)::int` })
  .from(intakeItems)
  .where(eq(intakeItems.batchId, batch.id))
  .groupBy(intakeItems.status);
const byStatus = Object.fromEntries(st.map((r) => [r.status, r.n]));
const processed = N - ((byStatus.failed ?? 0) + (byStatus.queued ?? 0));
console.log(
  `1) ${N} resumes in ${secs.toFixed(1)} s (${(N / secs).toFixed(1)}/s), statuses`,
  byStatus,
);

// ---------------------------------------------------------------------------------------------------------------- 2. duplicates
interface Probe {
  truth: boolean;
  kind: string;
  item?: string;
}
const base = Array.from({ length: 150 }, (_, i) => makePersona(2000, i));
const b2 = await createBatch(actor, { name: "dedupe base" });
for (let i = 0; i < base.length; i += 25)
  await addFiles(
    actor,
    b2.id,
    base.slice(i, i + 25).map((p, k) => render(p, "classic", FORMATS[(i + k) % 3], i + k)),
  );
await drain();
const before = new Set((await db.select({ id: candidates.id }).from(candidates)).map((c) => c.id));
const probes: {
  p: ReturnType<typeof makePersona>;
  layout: (typeof LAYOUTS)[number];
  fmt: Format;
  meta: Probe;
}[] = [];
const variant = (i: number) => base[i];
for (let i = 0; i < 30; i++)
  probes.push({
    p: variant(i),
    layout: "pipe",
    fmt: "docx",
    meta: { truth: true, kind: "same email, other layout and format" },
  });
for (let i = 30; i < 45; i++)
  probes.push({
    p: {
      ...variant(i),
      email: `new.${variant(i).email}`,
      phoneRaw: variant(i).phone.replace("+91", "0"),
    },
    layout: "labelled",
    fmt: "txt",
    meta: { truth: true, kind: "new email, same phone and name" },
  });
for (let i = 45; i < 55; i++) {
  const [first, ...rest] = variant(i).name.split(" ");
  probes.push({
    p: { ...variant(i), name: `${first[0]}. ${rest.join(" ")}`, email: `alt.${variant(i).email}` },
    layout: "classic",
    fmt: "txt",
    meta: { truth: true, kind: "same phone, name shortened" },
  });
}
for (let i = 55; i < 60; i++)
  probes.push({
    p: {
      ...variant(i),
      email: `fuzzy.${variant(i).email}`,
      phone: `+9190009${String(90000 + i)}`,
      phoneRaw: `90009${90000 + i}`,
      name: variant(i).name.toUpperCase(),
    },
    layout: "messy",
    fmt: "txt",
    meta: { truth: true, kind: "new contacts, same name and company" },
  });
for (let i = 60; i < 80; i++) {
  const o = makePersona(3000, i);
  probes.push({
    p: { ...o, name: variant(i).name },
    layout: "classic",
    fmt: "docx",
    meta: { truth: false, kind: "same name, different person" },
  });
}
for (let i = 80; i < 100; i++) {
  const o = makePersona(3100, i);
  probes.push({
    p: {
      ...o,
      roles: o.roles.length
        ? [
            { ...o.roles[0], company: variant(i).roles[0]?.company ?? o.roles[0].company },
            ...o.roles.slice(1),
          ]
        : o.roles,
    },
    layout: "pipe",
    fmt: "docx",
    meta: { truth: false, kind: "same company, different person" },
  });
}
for (let i = 100; i < 120; i++) {
  const o = makePersona(3200, i);
  probes.push({
    p: { ...o, city: variant(i).city, skills: variant(i).skills },
    layout: "classic",
    fmt: "txt",
    meta: { truth: false, kind: "same city and skills, different person" },
  });
}
for (let i = 120; i < 122; i++) {
  const o = makePersona(3300, i);
  probes.push({
    p: {
      ...o,
      name: variant(i).name,
      roles:
        o.roles.length && variant(i).roles.length
          ? [{ ...o.roles[0], company: variant(i).roles[0].company }, ...o.roles.slice(1)]
          : o.roles,
    },
    layout: "classic",
    fmt: "docx",
    meta: { truth: false, kind: "same name AND same company, different person (hard)" },
  });
}
const b3 = await createBatch(actor, { name: "dedupe probes" });
const ids: string[] = [];
for (let i = 0; i < probes.length; i += 25) {
  const chunk = probes.slice(i, i + 25).map((x, k) => {
    const f = render(x.p, x.layout, x.fmt, i + k);
    return { filename: `probe${String(i + k).padStart(3, "0")}-${f.filename}`, bytes: f.bytes };
  });
  const r = await addFiles(actor, b3.id, chunk);
  ids.push(...r.item_ids);
  await drain();
}
const items = await db.select().from(intakeItems).where(inArray(intakeItems.id, ids));
const reviews = await db.select().from(duplicateReviews);
const newCands = (await db.select({ id: candidates.id }).from(candidates))
  .filter((c) => !before.has(c.id))
  .map((c) => c.id);
const inReview = new Set(
  reviews
    .filter((r) => newCands.includes(r.candidateId) || newCands.includes(r.matchId))
    .flatMap((r) => [r.candidateId, r.matchId]),
);
const bySeq = new Map(items.map((i) => [i.filename, i]));
let tp = 0,
  fp = 0,
  fn = 0,
  tn = 0;
const kinds: Record<string, { tp: number; fp: number; fn: number; tn: number }> = {};
for (let i = 0; i < probes.length; i++) {
  const it = [...bySeq.values()].find((x) =>
    x.filename.startsWith(`probe${String(i).padStart(3, "0")}-`),
  );
  if (!it) continue;
  const flagged =
    it.status === "duplicate" ||
    (it.candidateId != null && inReview.has(it.candidateId)) ||
    it.duplicateOfId != null;
  const k = (kinds[probes[i].meta.kind] ??= { tp: 0, fp: 0, fn: 0, tn: 0 });
  const truth = probes[i].meta.truth;
  if (flagged && truth) (tp++, k.tp++);
  else if (flagged && !truth) (fp++, k.fp++);
  else if (!flagged && truth) (fn++, k.fn++);
  else (tn++, k.tn++);
}
const precision = tp / Math.max(1, tp + fp);
const recall = tp / Math.max(1, tp + fn);
console.log(
  `2) duplicates: precision ${(precision * 100).toFixed(1)}% recall ${(recall * 100).toFixed(1)}% (tp ${tp}, fp ${fp}, fn ${fn}, tn ${tn})`,
  kinds,
);
const result = {
  generatedAt: new Date().toISOString(),
  machine: `${process.platform}/${process.arch}`,
  throughput: {
    files: N,
    seconds: Math.round(secs * 10) / 10,
    perSecond: Math.round((N / secs) * 10) / 10,
    workers: 4,
    statuses: byStatus,
    processed,
  },
  duplicates: { precision, recall, tp, fp, fn, tn, kinds },
};
mkdirSync(".eval-results", { recursive: true });
writeFileSync(".eval-results/intake-throughput.json", JSON.stringify(result, null, 1));
await pg.end({ timeout: 2 });
process.exit(0);
