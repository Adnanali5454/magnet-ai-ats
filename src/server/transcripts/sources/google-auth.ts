/**
 * Google domain wide delegation: a service account (JSON key kept as the credential `service_account_json`) signs a JWT that acts as the
 * interview account (config `interviewAccount`, interviews@example.com) for the given scope. Needs the Workspace admin to allow the scope for the
 * service account's client id. Not exercised against Google yet (no key): tests sign with a generated key and stub the token endpoint.
 */
import { createSign } from "node:crypto";
import type { ConnectorContext } from "../../connectors/types";

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export async function googleDelegatedToken(ctx: ConnectorContext, scope: string): Promise<string> {
  const raw = ctx.credentials.service_account_json;
  const subject = ctx.config.interviewAccount as string | undefined;
  if (!raw || !subject)
    throw new Error("A service account key and the interview account are needed for delegation");
  let key: { client_email: string; private_key: string; token_uri?: string };
  try {
    key = JSON.parse(raw);
  } catch {
    throw new Error("The service account key is not valid JSON");
  }
  const now = Math.floor(Date.now() / 1000);
  const uri = key.token_uri ?? "https://oauth2.googleapis.com/token";
  const head = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64(
    JSON.stringify({
      iss: key.client_email,
      sub: subject,
      scope,
      aud: uri,
      iat: now,
      exp: now + 3000,
    }),
  );
  const sig = createSign("RSA-SHA256").update(`${head}.${claims}`).sign(key.private_key);
  const jwt = `${head}.${claims}.${b64(sig)}`;
  const res = await ctx.fetch(
    uri,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt,
      }).toString(),
    },
    { action: "token_delegated", mask: [raw, jwt] },
  );
  if (res.status >= 400)
    throw new Error(
      `Google refused the delegated sign-in (HTTP ${res.status}). Check that the admin allowed the scope for the service account.`,
    );
  const b = (await res.json()) as { access_token?: string };
  if (!b.access_token) throw new Error("Google did not return a token");
  return b.access_token;
}
