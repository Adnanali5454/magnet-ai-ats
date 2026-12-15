import { afterEach, describe, expect, it } from "vitest";
import { sameOrigin } from "../../src/server/api/http";

const req = (url: string, origin?: string) =>
  new Request(url, { method: "POST", headers: origin ? { origin } : {} });

afterEach(() => {
  delete process.env.APP_URL;
  delete process.env.CAREERS_PUBLIC_URL;
});

describe("sameOrigin behind the TLS proxy", () => {
  it("accepts no Origin header and the exact request origin", () => {
    expect(sameOrigin(req("http://localhost:4100/api/x"))).toBe(true);
    expect(sameOrigin(req("http://localhost:4100/api/x", "http://localhost:4100"))).toBe(true);
  });
  it("accepts the https APP_URL origin although the app sees http (Caddy terminates TLS)", () => {
    process.env.APP_URL = "https://magnet.example.test";
    expect(sameOrigin(req("http://magnet.example.test/api/x", "https://magnet.example.test"))).toBe(
      true,
    );
  });
  it("accepts the careers origin and refuses every other origin", () => {
    process.env.APP_URL = "https://magnet.example.test";
    process.env.CAREERS_PUBLIC_URL = "https://careers.example.test";
    expect(
      sameOrigin(
        req("http://careers.example.test/api/careers/apply", "https://careers.example.test"),
      ),
    ).toBe(true);
    expect(sameOrigin(req("http://magnet.example.test/api/x", "https://evil.example.test"))).toBe(
      false,
    );
    expect(sameOrigin(req("http://magnet.example.test/api/x", "http://magnet.example.test"))).toBe(
      true,
    );
    expect(
      sameOrigin(req("http://magnet.example.test/api/x", "https://magnet.example.test.evil.test")),
    ).toBe(false);
  });
});
