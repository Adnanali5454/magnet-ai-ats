/**
 * Client for the magnet-ml container (ml/, Python FastAPI). Plain fetch with a timeout on every call; tests use FakeMlClient.
 * /parse, /scan and /redact are live since Phase 1 part B (Docling, Tesseract, pdfminer, LLM Guard, Presidio inside the container).
 * Without MAGNET_ML_URL, getMlClient() returns the built-in LocalMlClient (ml/local.ts): enough for text, HTML, e-mail, RTF, ODT, DOCX and
 * simple PDFs, so the app runs and demos offline; scans, photos and legacy DOC need the container.
 * The base URL comes from MAGNET_ML_URL (for example http://ml:8000). Without it there is no client and health reports "not configured".
 */

export interface MlHealth {
  status: "ok" | "down" | "not_configured";
  version?: string;
  detail?: string;
  /** "heavy" when the container runs Docling, LLM Guard and the large Presidio model; "light" otherwise (older containers report nothing) */
  profile?: "light" | "heavy";
  /** the container has a prompt-injection model on top of the pattern scanner */
  llmGuard?: boolean;
}

export interface MlParseRequest {
  filename: string;
  contentType: string;
  dataBase64: string;
  /** auto (default): the container picks the engine. fast: light readers only. heavy: Docling for every PDF, DOCX and picture. */
  mode?: "auto" | "fast" | "heavy";
}
export interface MlHiddenFinding {
  /** white_on_white | tiny_text | off_page | not_rendered | docx_hidden | docx_field | docx_comment | docx_deleted | metadata | html_hidden | alt_text */
  kind: string;
  text: string;
  page: number | null;
  detail: string;
}
export interface MlLayoutBlock {
  page: number;
  type: string;
  text: string;
  bbox?: number[];
}
export interface MlParseResult {
  /** the text a person sees: hidden text is already removed */
  text: string;
  pages: number;
  layout?: MlLayoutBlock[];
  /** text a person would not see, with where it hid */
  hidden?: MlHiddenFinding[];
  metadata?: Record<string, string>;
  parser?: string;
  ocr?: boolean;
  ocrConfidence?: number;
  kind?: string;
  contentType?: string;
  ms?: number;
  warnings?: string[];
  /** e-mail files: attachments to ingest as their own files */
  attachments?: { filename: string; contentType: string; dataBase64: string }[];
}
export interface MlScanRequest {
  text: string;
}
export interface MlScanResult {
  flags: {
    kind: string;
    patternId?: string;
    channel?: string;
    lang?: string;
    excerpt: string;
    score: number;
  }[];
  patternVersion?: string;
  llmGuard?: boolean;
}
export interface MlRedactRequest {
  text: string;
  language?: string;
}
export interface MlRedactResult {
  text: string;
  entities: { kind: string; start: number; end: number }[];
  engine?: string;
}

export interface MlClient {
  health(): Promise<MlHealth>;
  parse(req: MlParseRequest): Promise<MlParseResult>;
  scan(req: MlScanRequest): Promise<MlScanResult>;
  redact(req: MlRedactRequest): Promise<MlRedactResult>;
}

export class MlNotImplementedError extends Error {
  constructor(endpoint: string) {
    super(`magnet-ml ${endpoint} is not built yet (arrives in Phase 1 or 2)`);
    this.name = "MlNotImplementedError";
  }
}

/** The file needs an engine this client does not have (OCR, legacy DOC). The queue job marks the item "needs the parser service". */
export class MlNeedsEngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MlNeedsEngineError";
  }
}

export class MlUnprocessableError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message);
    this.name = "MlUnprocessableError";
  }
}

export class MlUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MlUnavailableError";
  }
}

type FetchFn = typeof fetch;

export class HttpMlClient implements MlClient {
  constructor(
    private readonly baseUrl: string,
    private readonly opts: { timeoutMs?: number; healthTimeoutMs?: number; fetch?: FetchFn } = {},
  ) {}

  /** Health for the fallback decision, cached for a minute so a burst of failures does not hammer /health. */
  private caps: { at: number; health: MlHealth } | null = null;
  private async capabilities(): Promise<MlHealth> {
    if (this.caps && Date.now() - this.caps.at < 60_000) return this.caps.health;
    const health = await this.health();
    this.caps = { at: Date.now(), health };
    return health;
  }

  private async call<T>(path: string, init: RequestInit, timeoutMs: number): Promise<T> {
    const f = this.opts.fetch ?? fetch;
    let res: Response;
    try {
      res = await f(`${this.baseUrl.replace(/\/$/, "")}${path}`, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      throw new MlUnavailableError(
        timedOut ? `magnet-ml ${path} timed out` : `magnet-ml ${path} is unreachable`,
      );
    }
    if (res.status === 501) throw new MlNotImplementedError(path);
    if (res.status === 422) {
      const b = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      throw new MlUnprocessableError(
        b.error ?? "The file could not be read",
        b.code ?? "unreadable",
      );
    }
    if (!res.ok) throw new MlUnavailableError(`magnet-ml ${path} answered ${res.status}`);
    return (await res.json()) as T;
  }

  private post<T>(path: string, body: unknown): Promise<T> {
    return this.call<T>(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      this.opts.timeoutMs ?? 120_000,
    );
  }

  async health(): Promise<MlHealth> {
    try {
      const h = await this.call<{
        status?: string;
        version?: string;
        profile?: string;
        capabilities?: { llmGuard?: boolean };
      }>("/health", { method: "GET" }, this.opts.healthTimeoutMs ?? 2_000);
      return {
        status: h.status === "ok" ? "ok" : "down",
        version: h.version,
        profile: h.profile ? (h.profile === "heavy" ? "heavy" : "light") : undefined,
        llmGuard: h.capabilities ? h.capabilities.llmGuard === true : undefined,
      };
    } catch (e) {
      return { status: "down", detail: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * The container picks the engine itself (mode "auto": Docling for columns, tables and scans on a heavy container, the light readers
   * otherwise). If a heavy parse times out or fails, the same file is retried once in "fast" mode, which is what a light container runs anyway.
   */
  async parse(req: MlParseRequest) {
    try {
      return await this.post<MlParseResult>("/parse", { ...req, mode: req.mode ?? "auto" });
    } catch (e) {
      if (req.mode === "fast" || !(e instanceof MlUnavailableError)) throw e;
      const h = await this.capabilities();
      if (h.status !== "ok" || h.profile !== "heavy") throw e;
      const r = await this.post<MlParseResult>("/parse", { ...req, mode: "fast" });
      return {
        ...r,
        warnings: [...(r.warnings ?? []), "heavy parse failed; used the light readers"],
      };
    }
  }
  /** useModel is sent as true; a light container (no LLM Guard) simply runs the pattern scanner only. */
  scan(req: MlScanRequest) {
    return this.post<MlScanResult>("/scan", { ...req, useModel: true });
  }
  redact(req: MlRedactRequest) {
    return this.post<MlRedactResult>("/redact", req);
  }
}

/** A test double that records calls. Pass handlers to return something other than "not built yet". */
export class FakeMlClient implements MlClient {
  readonly calls: { method: string; request: unknown }[] = [];
  constructor(
    private readonly handlers: Partial<{
      health: () => MlHealth;
      parse: (r: MlParseRequest) => MlParseResult;
      scan: (r: MlScanRequest) => MlScanResult;
      redact: (r: MlRedactRequest) => MlRedactResult;
    }> = {},
  ) {}
  async health(): Promise<MlHealth> {
    this.calls.push({ method: "health", request: null });
    return this.handlers.health?.() ?? { status: "ok", version: "fake" };
  }
  async parse(req: MlParseRequest): Promise<MlParseResult> {
    this.calls.push({ method: "parse", request: req });
    if (!this.handlers.parse) throw new MlNotImplementedError("/parse");
    return this.handlers.parse(req);
  }
  async scan(req: MlScanRequest): Promise<MlScanResult> {
    this.calls.push({ method: "scan", request: req });
    if (!this.handlers.scan) throw new MlNotImplementedError("/scan");
    return this.handlers.scan(req);
  }
  async redact(req: MlRedactRequest): Promise<MlRedactResult> {
    this.calls.push({ method: "redact", request: req });
    if (!this.handlers.redact) throw new MlNotImplementedError("/redact");
    return this.handlers.redact(req);
  }
}

let override: MlClient | null | undefined;

/** The configured client, or null when MAGNET_ML_URL is not set. Tests can swap it with setMlClient. */
export function getMlClient(): MlClient | null {
  if (override !== undefined) return override;
  const url = (process.env.MAGNET_ML_URL ?? "").trim();
  return url ? new HttpMlClient(url) : null;
}

/** The client intake uses: the container when configured, else the built-in reader (set MAGNET_INTAKE_LOCAL_PARSER=off to disable it). */
export async function getIntakeMlClient(): Promise<MlClient | null> {
  const c = getMlClient();
  if (c) return c;
  if ((process.env.MAGNET_INTAKE_LOCAL_PARSER ?? "on").toLowerCase() === "off") return null;
  const { LocalMlClient } = await import("./local");
  return new LocalMlClient();
}

export function setMlClient(client: MlClient | null | undefined): void {
  override = client;
}
