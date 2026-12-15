/** Queue and ML status for /api/health. Never throws and never makes the web check fail: the web container is healthy without them. */
import { startBoss, startedBoss } from "../queue/boss";
import { registerBuiltinJobs } from "../queue/jobs";
import { getMlClient } from "../ml/client";

export interface ExtraHealth {
  queue: { status: "ok" | "no_worker" | "unknown"; workers: number };
  ml: { status: "ok" | "down" | "not_configured" };
}

export async function extraHealth(): Promise<ExtraHealth> {
  let queue: ExtraHealth["queue"] = { status: "unknown", workers: 0 };
  try {
    registerBuiltinJobs();
    const boss =
      startedBoss() ??
      (await Promise.race([
        startBoss("web"),
        new Promise<undefined>((r) => setTimeout(() => r(undefined), 3000)),
      ]));
    if (boss) {
      const n = (await boss.getInstances()).filter((i) => i.name === "worker" && i.live).length;
      queue = { status: n > 0 ? "ok" : "no_worker", workers: n };
    }
  } catch {
    queue = { status: "unknown", workers: 0 };
  }
  const ml = getMlClient();
  return { queue, ml: { status: ml ? (await ml.health()).status : "not_configured" } };
}
