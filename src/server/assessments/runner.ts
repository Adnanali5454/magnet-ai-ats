/**
 * Which code runner to use for a workspace: the Judge0 connector when it is switched on and has an address, else the JUDGE0_URL
 * environment variable (single server setups), else the offline runner. Tests install their own with setCodeRunner.
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { assessmentAttempts, assessments, connectors } from "../db/schema";
import { buildContext } from "../connectors/instance";
import {
  Judge0Runner,
  OfflineRunner,
  getCodeRunner,
  hasRunnerOverride,
  type CodeRunner,
} from "./judge0";

export async function runnerForWorkspace(db: Db, workspaceId: string): Promise<CodeRunner> {
  if (hasRunnerOverride()) return getCodeRunner();
  const [c] = await db
    .select({ enabled: connectors.enabled })
    .from(connectors)
    .where(and(eq(connectors.workspaceId, workspaceId), eq(connectors.type, "judge0")));
  if (c?.enabled) {
    const ctx = await buildContext(db, workspaceId, "judge0");
    const base = typeof ctx.config.baseUrl === "string" ? ctx.config.baseUrl : "";
    if (base)
      return new Judge0Runner({
        baseUrl: base,
        authToken: ctx.credentials.auth_token || undefined,
      });
    return new OfflineRunner();
  }
  return getCodeRunner();
}

export async function runnerForAttempt(db: Db, attemptId: string): Promise<CodeRunner> {
  const [r] = await db
    .select({ ws: assessments.workspaceId })
    .from(assessmentAttempts)
    .innerJoin(assessments, eq(assessments.id, assessmentAttempts.assessmentId))
    .where(eq(assessmentAttempts.id, attemptId));
  return r ? runnerForWorkspace(db, r.ws) : getCodeRunner();
}
