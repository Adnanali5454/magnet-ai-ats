/** Worker process entry: npm run worker. Runs queue handlers, cron schedules and maintenance. The web process only enqueues. */
import { writeFileSync } from "node:fs";
import { closeDb } from "./server/db/client";
import { logLine } from "./server/queue/runner";
import { startWorker } from "./server/queue/worker-runtime";
import { listJobs } from "./server/queue/registry";

const w = await startWorker();
logLine("info", "worker started", { jobs: listJobs().map((j) => j.name) });

// Heartbeat file for the container health check: touched every 15 seconds while the event loop is alive.
const HEARTBEAT = process.env.WORKER_HEARTBEAT_FILE ?? "/tmp/worker.heartbeat";
const beat = () => {
  try {
    writeFileSync(HEARTBEAT, String(Date.now()));
  } catch {
    // read-only file system or missing directory: the health check will report it
  }
};
beat();
setInterval(beat, 15_000).unref();

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logLine("info", "worker stopping", { signal });
  try {
    await w.stop();
    await closeDb();
  } finally {
    process.exit(0);
  }
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
