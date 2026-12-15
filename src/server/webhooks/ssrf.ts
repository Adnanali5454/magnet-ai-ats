/*
 * Adapted from HRIS.
 */
/**
 * Outbound HTTP for user-supplied URLs (webhooks) with an SSRF guard.
 *
 * - https only in production; http is allowed elsewhere so local receivers can be tested.
 * - Every address the host resolves to is checked AT CONNECT TIME (custom DNS lookup on the socket), so DNS
 *   rebinding cannot swap in a private address after validation. IP literals are checked up front.
 * - Refused: private (10/8, 172.16/12, 192.168/16, fc00::/7), loopback (allowed outside production only),
 *   link-local and cloud metadata (169.254/16, fe80::/10), CGNAT, multicast, reserved and documentation ranges.
 *   WEBHOOK_ALLOW_PRIVATE_HOSTS (comma separated host names) exempts intranet receivers from the private check;
 *   link-local / metadata addresses are never allowed.
 * - Redirects are not followed; the response body is read up to a small cap.
 */
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const isProd = () => process.env.NODE_ENV === "production";

function blockList(ranges: Array<[string, number, "ipv4" | "ipv6"]>) {
  const b = new net.BlockList();
  for (const [addr, prefix, type] of ranges) b.addSubnet(addr, prefix, type);
  return b;
}

/** never reachable, whatever the configuration */
const ALWAYS = blockList([
  ["169.254.0.0", 16, "ipv4"], // link-local, AWS / ECS metadata (169.254.169.254, 169.254.170.2)
  ["0.0.0.0", 8, "ipv4"],
  ["224.0.0.0", 4, "ipv4"], // multicast
  ["240.0.0.0", 4, "ipv4"], // reserved + broadcast
  ["fe80::", 10, "ipv6"],
  ["ff00::", 8, "ipv6"],
  ["::", 128, "ipv6"],
  ["fd00:ec2::", 32, "ipv6"], // AWS IMDS over IPv6
]);
const PRIVATE = blockList([
  ["10.0.0.0", 8, "ipv4"],
  ["172.16.0.0", 12, "ipv4"],
  ["192.168.0.0", 16, "ipv4"],
  ["100.64.0.0", 10, "ipv4"], // CGNAT
  ["192.0.0.0", 24, "ipv4"],
  ["192.0.2.0", 24, "ipv4"],
  ["198.18.0.0", 15, "ipv4"],
  ["198.51.100.0", 24, "ipv4"],
  ["203.0.113.0", 24, "ipv4"],
  ["fc00::", 7, "ipv6"],
  ["2001:db8::", 32, "ipv6"],
]);
const LOOPBACK = blockList([
  ["127.0.0.0", 8, "ipv4"],
  ["::1", 128, "ipv6"],
]);

function allowedPrivateHosts(): Set<string> {
  return new Set(
    (process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** IPv4 embedded in an IPv6 address (::ffff:a.b.c.d mapped, 64:ff9b::/96 NAT64), else null */
function embeddedV4(ip: string): string | null {
  const lower = ip.toLowerCase();
  const m = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (m) return m[1];
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const a = parseInt(hex[1], 16),
      b = parseInt(hex[2], 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return null;
}

/** Reason the address may not be contacted, or null when it is fine. */
export function blockedReason(ip: string, host = ""): string | null {
  const v4 = net.isIPv6(ip) ? embeddedV4(ip) : null;
  if (v4) return blockedReason(v4, host);
  const type = net.isIPv4(ip) ? "ipv4" : net.isIPv6(ip) ? "ipv6" : null;
  if (!type) return `invalid address ${ip}`;
  if (ALWAYS.check(ip, type)) return `${ip} is a link-local, metadata or reserved address`;
  if (LOOPBACK.check(ip, type)) return isProd() ? `${ip} is a loopback address` : null;
  if (PRIVATE.check(ip, type) && !allowedPrivateHosts().has(host.toLowerCase()))
    return `${ip} is a private network address`;
  return null;
}

export class UnsafeUrlError extends Error {}

/** Parse and validate a webhook target URL (scheme, credentials, IP literal). DNS is checked when connecting. */
export function assertSafeUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    throw new UnsafeUrlError("Enter a full URL, for example https://example.com/hooks/hris");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:")
    throw new UnsafeUrlError("Only http and https URLs are supported");
  if (u.protocol === "http:" && isProd()) throw new UnsafeUrlError("Webhook URLs must use https");
  if (u.username || u.password)
    throw new UnsafeUrlError("Put credentials in a header, not in the URL");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) {
    const why = blockedReason(host, host);
    if (why) throw new UnsafeUrlError(`Refusing ${why}`);
  } else if (isProd() && /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) {
    throw new UnsafeUrlError(`Refusing internal host ${host}`);
  }
  return u;
}

type LookupCb = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number,
) => void;

/** dns.lookup replacement used by the socket: refuses blocked addresses (works with autoSelectFamily's all:true). */
function guardedLookup(
  hostname: string,
  options: dns.LookupOptions | number | undefined,
  cb: LookupCb,
) {
  const opts: dns.LookupOptions =
    typeof options === "number" ? { family: options } : { ...(options ?? {}) };
  dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return cb(err, "");
    const list = addresses as dns.LookupAddress[];
    for (const a of list) {
      const why = blockedReason(a.address, hostname);
      if (why) {
        const e = new UnsafeUrlError(`Refusing ${hostname}: ${why}`) as NodeJS.ErrnoException;
        e.code = "EBLOCKED";
        return cb(e, "");
      }
    }
    if (!list.length)
      return cb(Object.assign(new Error(`${hostname} did not resolve`), { code: "ENOTFOUND" }), "");
    if (opts.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

export interface SafeResponse {
  status: number;
  headers: Record<string, string>;
  /** body text, at most maxBody characters */
  body: string;
  durationMs: number;
}

/** One HTTP request to a validated URL. Throws on network errors, timeouts and refused addresses. */
export function safeRequest(
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxBody?: number;
  } = {},
): Promise<SafeResponse> {
  let u: URL;
  try {
    u = assertSafeUrl(url);
  } catch (e) {
    return Promise.reject(e);
  }
  const mod = u.protocol === "https:" ? https : http;
  const timeoutMs = Math.min(Math.max(init.timeoutMs ?? 10_000, 1000), 60_000);
  const maxBody = init.maxBody ?? 4096;
  const started = Date.now();
  return new Promise<SafeResponse>((resolve, reject) => {
    const req = mod.request(
      u,
      {
        method: init.method ?? "POST",
        headers: {
          ...(init.headers ?? {}),
          ...(init.body !== undefined
            ? { "content-length": String(Buffer.byteLength(init.body)) }
            : {}),
        },
        lookup: guardedLookup as never,
        agent: false,
        timeout: timeoutMs,
      },
      (res) => {
        let size = 0;
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => {
          if (size < maxBody) chunks.push(c);
          size += c.length;
          if (size > 1024 * 1024) res.destroy(); // stop reading huge bodies
        });
        const done = () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: Object.fromEntries(
              Object.entries(res.headers).map(([k, v]) => [
                k,
                Array.isArray(v) ? v.join(", ") : String(v ?? ""),
              ]),
            ),
            body: Buffer.concat(chunks).toString("utf8").slice(0, maxBody),
            durationMs: Date.now() - started,
          });
        res.on("end", done);
        res.on("close", done);
        res.on("error", done);
      },
    );
    const timer = setTimeout(
      () =>
        req.destroy(
          Object.assign(new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s`), {
            code: "ETIMEDOUT",
          }),
        ),
      timeoutMs,
    );
    req.on("timeout", () =>
      req.destroy(
        Object.assign(new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s`), {
          code: "ETIMEDOUT",
        }),
      ),
    );
    req.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    req.on("close", () => clearTimeout(timer));
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}
