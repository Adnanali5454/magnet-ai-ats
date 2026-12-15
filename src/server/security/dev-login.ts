/**
 * DEV-ONLY sign-in. Works only when NODE_ENV is not production AND MAGNET_DEV_LOGIN=on.
 * With NODE_ENV=production and MAGNET_DEV_LOGIN set to anything but off, the server refuses to start (assertDevLoginSafe, called
 * from src/server/startup.ts). The real Microsoft Entra sign-in is added in Phase 0 part 2.
 */
import { isProduction } from "../env";

export function devLoginRequested(): boolean {
  return (process.env.MAGNET_DEV_LOGIN ?? "").toLowerCase() === "on";
}

export function devLoginEnabled(): boolean {
  return !isProduction() && devLoginRequested();
}

export function assertDevLoginSafe() {
  const v = (process.env.MAGNET_DEV_LOGIN ?? "").toLowerCase();
  if (isProduction() && v !== "" && v !== "off") {
    throw new Error(
      "MAGNET_DEV_LOGIN must be off or unset when NODE_ENV=production. Refusing to start.",
    );
  }
}
