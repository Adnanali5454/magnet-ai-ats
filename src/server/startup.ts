import { assertDevLoginSafe } from "./security/dev-login";

let done = false;

/** Safety checks that run once when the server handles its first request (and in tests). Throws to stop a bad configuration. */
export function runStartupChecks() {
  if (done) return;
  assertDevLoginSafe();
  done = true;
}
