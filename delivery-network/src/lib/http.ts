import { NextRequest, NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import crypto from "node:crypto";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
    public headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export const E = {
  badRequest: (m: string, d?: unknown) => new ApiError(400, "BAD_REQUEST", m, d),
  unauthorized: (m = "Authentication required") => new ApiError(401, "UNAUTHORIZED", m),
  forbidden: (m = "Not permitted", code = "FORBIDDEN") => new ApiError(403, code, m),
  notFound: (m = "Not found") => new ApiError(404, "NOT_FOUND", m),
  conflict: (code: string, m: string, d?: unknown) => new ApiError(409, code, m, d),
  gone: (code: string, m: string) => new ApiError(410, code, m),
  unprocessable: (code: string, m: string, d?: unknown) => new ApiError(422, code, m, d),
  unavailable: (code: string, m: string) => new ApiError(503, code, m),
};

export class Reply {
  constructor(
    public data: unknown,
    public status = 200,
    public headers: Record<string, string> = {},
  ) {}
}

type Level = "info" | "warn" | "error";
/** Structured logging. Never pass phone numbers, addresses, OTPs or tokens in fields. */
export function log(level: Level, msg: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}

export function clientIp(req: Request): string {
  const xf = req.headers.get("x-forwarded-for");
  return (xf ? xf.split(",")[0].trim() : req.headers.get("x-real-ip")) || "unknown";
}

/* ── in-process sliding-window rate limiter (per instance; OTP flows additionally enforce DB-backed limits) ── */
const buckets = new Map<string, number[]>();
export function rateLimit(key: string, limit: number, windowMs: number) {
  const now = Date.now();
  const arr = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    const retry = Math.ceil((windowMs - (now - arr[0])) / 1000);
    throw new ApiError(429, "RATE_LIMITED", "Too many requests. Please slow down.", { retryAfterSec: retry }, {
      "Retry-After": String(retry),
    });
  }
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 20_000) {
    for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > windowMs) buckets.delete(k);
  }
}

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  try {
    return schema.parse(data);
  } catch (e) {
    if (e instanceof ZodError) {
      throw new ApiError(400, "VALIDATION_ERROR", "Invalid request", e.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    }
    throw e;
  }
}

export function pageParams(q: URLSearchParams, defLimit = 25, max = 100) {
  const page = Math.max(1, parseInt(q.get("page") ?? "1", 10) || 1);
  const limit = Math.min(max, Math.max(1, parseInt(q.get("limit") ?? String(defLimit), 10) || defLimit));
  return { page, limit, offset: (page - 1) * limit };
}

export type Ctx<A> = {
  req: NextRequest;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  rawBody: string;
  ip: string;
  auth: A;
  requestId: string;
};

export type RouteOpts = {
  public?: boolean;
  perm?: string;
  raw?: boolean; // do not parse body (multipart / streaming)
  rate?: [number, number]; // [limit, windowSeconds] per identity
};

export type Route<A> = {
  method: string;
  pattern: string;
  handler: (c: Ctx<A>) => Promise<unknown>;
  opts: RouteOpts;
};

export function route<A>(
  method: Route<A>["method"],
  pattern: string,
  handler: Route<A>["handler"],
  opts: RouteOpts = {},
): Route<A> {
  return { method, pattern, handler, opts };
}

function match(pattern: string, segs: string[]): Record<string, string> | null {
  const p = pattern.split("/").filter(Boolean);
  if (p.length !== segs.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(":")) params[p[i].slice(1)] = decodeURIComponent(segs[i]);
    else if (p[i] !== segs[i]) return null;
  }
  return params;
}

function pgCode(e: unknown): string | undefined {
  const x = e as { code?: string; cause?: { code?: string } };
  return x?.cause?.code ?? x?.code;
}

export function makeRouter<A>(
  routes: Route<A>[],
  authenticate: (req: NextRequest, opts: RouteOpts, rawBody: string) => Promise<A>,
  scope: string,
) {
  return async function handle(req: NextRequest, ctx: { params: Promise<{ path?: string[] }> }) {
    const requestId = crypto.randomUUID();
    const started = Date.now();
    const ip = clientIp(req);
    const segs = (await ctx.params).path ?? [];
    let status = 500;
    try {
      let found: { r: Route<A>; params: Record<string, string> } | null = null;
      let pathMatched = false;
      for (const r of routes) {
        const params = match(r.pattern, segs);
        if (params) {
          pathMatched = true;
          if (r.method === req.method) {
            found = { r, params };
            break;
          }
        }
      }
      if (!found) {
        if (pathMatched) throw new ApiError(405, "METHOD_NOT_ALLOWED", "Method not allowed");
        throw E.notFound("Unknown endpoint");
      }
      const { r, params } = found;
      rateLimit(`${scope}:ip:${ip}`, 600, 60_000);
      if (r.opts.rate) rateLimit(`${scope}:${r.pattern}:${ip}`, r.opts.rate[0], r.opts.rate[1] * 1000);

      let rawBody = "";
      let body: unknown = undefined;
      if (!r.opts.raw && ["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
        rawBody = await req.text();
        if (rawBody.length > 512_000) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body too large");
        if (rawBody) {
          try {
            body = JSON.parse(rawBody);
          } catch {
            throw E.badRequest("Body must be valid JSON");
          }
        }
      }
      const auth = await authenticate(req, r.opts, rawBody);
      const out = await r.handler({ req, params, query: req.nextUrl.searchParams, body, rawBody, ip, auth, requestId });
      if (out instanceof Response) {
        status = out.status;
        return out;
      }
      const reply = out instanceof Reply ? out : new Reply(out);
      status = reply.status;
      return NextResponse.json({ data: reply.data, requestId }, { status: reply.status, headers: { "Cache-Control": "no-store", ...reply.headers } });
    } catch (e) {
      let apiErr: ApiError;
      if (e instanceof ApiError) apiErr = e;
      else if (pgCode(e) === "23505") apiErr = new ApiError(409, "CONFLICT", "Conflicting concurrent update");
      else if (pgCode(e) === "23503") apiErr = new ApiError(409, "REFERENCE_CONFLICT", "Referenced record state conflict");
      else if (pgCode(e) === "40001" || pgCode(e) === "40P01") apiErr = new ApiError(503, "RETRY", "Temporary contention, retry");
      else {
        apiErr = new ApiError(500, "INTERNAL", "Internal error");
        log("error", "unhandled", { scope, requestId, path: segs.join("/"), err: e instanceof Error ? e.message : String(e), stack: e instanceof Error ? e.stack?.split("\n").slice(0, 4).join(" | ") : undefined });
      }
      status = apiErr.status;
      return NextResponse.json(
        { error: { code: apiErr.code, message: apiErr.message, details: apiErr.details }, requestId },
        { status: apiErr.status, headers: { "Cache-Control": "no-store", ...(apiErr.headers ?? {}) } },
      );
    } finally {
      if (status >= 400 || Date.now() - started > 1500) {
        log(status >= 500 ? "error" : "info", "request", { scope, requestId, method: req.method, path: segs.join("/").replace(/[0-9a-f-]{36}/g, ":id"), status, ms: Date.now() - started });
      }
    }
  };
}
