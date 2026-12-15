import { describe, expect, it, vi } from "vitest";
import {
  FakeMlClient,
  HttpMlClient,
  MlNotImplementedError,
  MlUnavailableError,
} from "../../src/server/ml/client";

describe("ML client", () => {
  it("reads health", async () => {
    const f = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ status: "ok", version: "0.1.0" })));
    const c = new HttpMlClient("http://ml:8000/", { fetch: f as unknown as typeof fetch });
    expect(await c.health()).toEqual({ status: "ok", version: "0.1.0" });
    expect(f.mock.calls[0][0]).toBe("http://ml:8000/health");
  });
  it("reports down instead of throwing on health", async () => {
    const f = vi.fn().mockRejectedValue(new Error("refused"));
    const c = new HttpMlClient("http://ml:8000", { fetch: f as unknown as typeof fetch });
    expect((await c.health()).status).toBe("down");
  });
  it("maps 501 to not implemented and 5xx to unavailable", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 501 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }));
    const c = new HttpMlClient("http://ml:8000", { fetch: f as unknown as typeof fetch });
    await expect(c.scan({ text: "x" })).rejects.toBeInstanceOf(MlNotImplementedError);
    await expect(c.redact({ text: "x" })).rejects.toBeInstanceOf(MlUnavailableError);
  });
  it("passes a timeout signal", async () => {
    const f = vi.fn().mockResolvedValue(new Response("{}", { status: 501 }));
    await new HttpMlClient("http://ml:8000", { fetch: f as unknown as typeof fetch })
      .parse({ filename: "a", contentType: "b", dataBase64: "" })
      .catch(() => {});
    expect(f.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });
  it("fake records calls", async () => {
    const fake = new FakeMlClient({ scan: () => ({ flags: [] }) });
    await fake.scan({ text: "hi" });
    await expect(
      fake.parse({ filename: "a", contentType: "b", dataBase64: "" }),
    ).rejects.toBeInstanceOf(MlNotImplementedError);
    expect(fake.calls.map((c) => c.method)).toEqual(["scan", "parse"]);
  });

  it("reports the profile of a heavy container", async () => {
    const f = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "ok",
          version: "0.3.0",
          profile: "heavy",
          capabilities: { llmGuard: true },
        }),
      ),
    );
    const h = await new HttpMlClient("http://ml:8000", {
      fetch: f as unknown as typeof fetch,
    }).health();
    expect(h).toMatchObject({ status: "ok", profile: "heavy", llmGuard: true });
  });
  it("sends mode auto, and retries a failed heavy parse once in fast mode", async () => {
    const ok = { text: "Asha", pages: 1 };
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 500 })) // parse (heavy) fails
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "ok", profile: "heavy" }))) // health
      .mockResolvedValueOnce(new Response(JSON.stringify(ok))); // parse fast
    const c = new HttpMlClient("http://ml:8000", { fetch: f as unknown as typeof fetch });
    const r = await c.parse({ filename: "a.pdf", contentType: "", dataBase64: "QQ==" });
    expect(JSON.parse(f.mock.calls[0][1].body).mode).toBe("auto");
    expect(JSON.parse(f.mock.calls[2][1].body).mode).toBe("fast");
    expect(r.text).toBe("Asha");
    expect(r.warnings?.[0]).toMatch(/light readers/);
  });
  it("does not retry on a light container", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "ok", profile: "light" })));
    const c = new HttpMlClient("http://ml:8000", { fetch: f as unknown as typeof fetch });
    await expect(
      c.parse({ filename: "a", contentType: "", dataBase64: "QQ==" }),
    ).rejects.toBeInstanceOf(MlUnavailableError);
    expect(f).toHaveBeenCalledTimes(2);
  });
});
