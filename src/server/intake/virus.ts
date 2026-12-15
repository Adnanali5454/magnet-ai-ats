/**
 * Virus scan hook. Production: ClamAV (clamd) over TCP INSTREAM (CLAMAV_HOST, CLAMAV_PORT, default 3310). Tests and offline demos use
 * FakeVirusScanner. Without a scanner configured the built-in check only catches the EICAR test file and the result says "skipped", so the
 * UI and the audit never claim a file was scanned when it was not.
 */
import { connect } from "node:net";

export type ScanVerdict = {
  status: "clean" | "infected" | "skipped" | "error";
  signature?: string;
  detail?: string;
};
export interface VirusScanner {
  readonly name: string;
  scan(bytes: Uint8Array, filename: string): Promise<ScanVerdict>;
}

const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

export class ClamdScanner implements VirusScanner {
  readonly name = "clamav";
  constructor(
    private host: string,
    private port = 3310,
    private timeoutMs = 20_000,
  ) {}
  scan(bytes: Uint8Array): Promise<ScanVerdict> {
    return new Promise((resolve) => {
      const sock = connect({ host: this.host, port: this.port });
      let out = "";
      const done = (v: ScanVerdict) => {
        sock.destroy();
        resolve(v);
      };
      sock.setTimeout(this.timeoutMs, () =>
        done({ status: "error", detail: "the virus scanner timed out" }),
      );
      sock.on("error", (e) =>
        done({
          status: "error",
          detail: `the virus scanner is unreachable (${(e as NodeJS.ErrnoException).code ?? "error"})`,
        }),
      );
      sock.on("data", (d) => (out += d.toString()));
      sock.on("end", () => {
        const m = /stream:\s*(.+?)\s*(FOUND|OK|ERROR)\s*\0?$/.exec(out.trim());
        if (!m)
          return done({ status: "error", detail: "unexpected answer from the virus scanner" });
        if (m[2] === "OK") return done({ status: "clean" });
        if (m[2] === "FOUND") return done({ status: "infected", signature: m[1] });
        done({ status: "error", detail: m[1].slice(0, 120) });
      });
      sock.on("connect", () => {
        sock.write("zINSTREAM\0");
        const CH = 64 * 1024;
        for (let i = 0; i < bytes.length; i += CH) {
          const part = bytes.subarray(i, i + CH);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          sock.write(len);
          sock.write(part);
        }
        sock.write(Buffer.alloc(4));
      });
    });
  }
}

/** For tests and demos: pass a function that decides. Records what it saw. */
export class FakeVirusScanner implements VirusScanner {
  readonly name = "fake";
  readonly seen: string[] = [];
  constructor(
    private decide: (bytes: Uint8Array, filename: string) => ScanVerdict = (b) =>
      Buffer.from(b).includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE")
        ? { status: "infected", signature: "Eicar-Test-Signature" }
        : { status: "clean" },
  ) {}
  async scan(bytes: Uint8Array, filename: string): Promise<ScanVerdict> {
    this.seen.push(filename);
    return this.decide(bytes, filename);
  }
}

class BuiltinScanner implements VirusScanner {
  readonly name = "builtin";
  async scan(bytes: Uint8Array): Promise<ScanVerdict> {
    if (Buffer.from(bytes.subarray(0, 4096)).toString("latin1").includes(EICAR))
      return { status: "infected", signature: "Eicar-Test-Signature" };
    return { status: "skipped", detail: "no virus scanner is configured" };
  }
}

let override: VirusScanner | null | undefined;
export function setVirusScanner(s: VirusScanner | null | undefined) {
  override = s;
}
export function getVirusScanner(): VirusScanner {
  if (override) return override;
  const host = (process.env.CLAMAV_HOST ?? "").trim();
  if (host) return new ClamdScanner(host, Number(process.env.CLAMAV_PORT ?? "3310") || 3310);
  return new BuiltinScanner();
}
