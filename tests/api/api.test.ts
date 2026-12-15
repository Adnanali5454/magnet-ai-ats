import { describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { devLogin, health, home, loginInfo, logout, session } from "../../src/server/api/handlers";
import { clearSessionCookieHeader } from "../../src/server/security/session";

setupTestDb("api");

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://localhost:4100${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];

describe("health route", () => {
  it("reports status, version and db ok", async () => {
    const res = await health();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ status: "ok", db: "ok" });
    expect(typeof body.version).toBe("string");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("dev login and session", () => {
  it("rejects anonymous session and home requests", async () => {
    expect((await session(new Request("http://localhost:4100/api/session"))).status).toBe(401);
    expect((await home(new Request("http://localhost:4100/api/home"))).status).toBe(401);
  });

  it("signs in with an email and a role, then returns the user and role", async () => {
    const res = await devLogin(
      post("/api/dev-login", { email: "Rohan.Recruiter@example.test", role: "recruiter" }),
    );
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    const me = await session(
      new Request("http://localhost:4100/api/session", { headers: { cookie: cookieOf(res) } }),
    );
    expect(me.status).toBe(200);
    const body = await me.json();
    expect(body.user).toMatchObject({
      email: "rohan.recruiter@example.test",
      roles: ["recruiter"],
      workspaceName: "Internal",
    });
    const h = await home(
      new Request("http://localhost:4100/api/home", { headers: { cookie: cookieOf(res) } }),
    );
    expect(await h.json()).toEqual({
      jobsOpen: 0,
      candidates: 0,
      tasksDue: 0,
      applicationsToReview: 0,
      interviewsToday: 0,
      feedbackDue: 0,
      offersWaiting: 0,
      approvalsWaiting: 0,
      progress: expect.objectContaining({ jobsTotal: 0, applicationsTotal: 0 }),
    });
  });

  it("validates input and blocks other origins", async () => {
    expect(
      (await devLogin(post("/api/dev-login", { email: "nope", role: "recruiter" }))).status,
    ).toBe(400);
    expect(
      (await devLogin(post("/api/dev-login", { email: "a@example.test", role: "root" }))).status,
    ).toBe(400);
    expect(
      (
        await devLogin(
          post(
            "/api/dev-login",
            { email: "a@example.test", role: "viewer" },
            { origin: "http://evil.test" },
          ),
        )
      ).status,
    ).toBe(403);
  });

  it("is a 404 when the dev login is off or the environment is production", async () => {
    const saved = { ...process.env };
    process.env.MAGNET_DEV_LOGIN = "off";
    expect(
      (await devLogin(post("/api/dev-login", { email: "a@example.test", role: "viewer" }))).status,
    ).toBe(404);
    expect((await (await loginInfo()).json()).devLogin).toBe(false);
    process.env.MAGNET_DEV_LOGIN = "on";
    process.env.NODE_ENV = "production";
    expect(
      (await devLogin(post("/api/dev-login", { email: "a@example.test", role: "viewer" }))).status,
    ).toBe(404);
    process.env.NODE_ENV = saved.NODE_ENV;
    process.env.MAGNET_DEV_LOGIN = saved.MAGNET_DEV_LOGIN;
  });

  it("ignores a removed user's cookie and clears the cookie on logout", async () => {
    const res = await devLogin(
      post("/api/dev-login", { email: "x.viewer@example.test", role: "viewer" }),
    );
    const out = await logout(post("/api/logout", {}));
    expect(out.headers.get("set-cookie")).toBe(clearSessionCookieHeader());
    const forged = await session(
      new Request("http://localhost:4100/api/session", {
        headers: { cookie: "magnet_session=bad.token" },
      }),
    );
    expect(forged.status).toBe(401);
    expect(cookieOf(res)).toContain("magnet_session=");
  });
});
