/** The secret the LiveKit agent worker sends with a finished transcript. Only its SHA-256 is stored (a connector credential). */
import { createHash, randomBytes } from "node:crypto";

export const AGENT_SECRET_KEY = "agent_secret_hash";
export const newAgentSecret = () => randomBytes(32).toString("base64url");
export const hashAgentSecret = (s: string) => createHash("sha256").update(s).digest("hex");
