import { devLogin } from "../../src/server/api/handlers";
import type { RoleKey } from "../../src/lib/roles";

/** Cookie header for a dev-login user with one role (tests only). */
export async function cookieFor(email: string, role: RoleKey): Promise<string> {
  const res = await devLogin(
    new Request("http://localhost:4100/api/dev-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, role }),
    }),
  );
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}
