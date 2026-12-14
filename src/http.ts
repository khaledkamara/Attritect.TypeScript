/**
 * The HTTP API (C#: CrudController / MapCrudEngine), framework-agnostic: `handleCrudRequest` maps one request to
 * one response, and `createNodeHandler` plugs it into node:http. Express, Fastify or NestJS adapters are a few lines.
 *
 *   GET    {base}/{page}?f.name=x&sort=name:asc&page=1&size=20   list
 *   GET    {base}/{page}/schema                                  page schema
 *   GET    {base}/{page}/lookup?q=&ids=1,2&take=20               lookup options
 *   GET    {base}/{page}/unique?field=&value=&id=                unique check
 *   GET    {base}/{page}/deleted                                 soft-deleted rows
 *   GET    {base}/{page}/{id}                                    one row
 *   POST   {base}/{page}                                         create
 *   PUT    {base}/{page}/{id}                                    update
 *   DELETE {base}/{page}/{id}                                    delete
 *   POST   {base}/{page}/{id}/restore                            restore
 *   DELETE {base}/{page}/{id}/purge                              purge
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { CrudEngine, CrudSession } from "./engine.js";
import { CrudError, CrudForbiddenError, CrudValidationError } from "./errors.js";
import { parsePageQuery } from "./query.js";
import { resolveTenant, type CrudUser, type TenantContext } from "./security.js";

export interface CrudRequest {
  method: string;
  /** Path after the base, e.g. "/pools/5". */
  path: string;
  query: URLSearchParams;
  body?: unknown;
}

export interface CrudResponse { status: number; body?: unknown }

function problem(error: unknown): CrudResponse {
  if (error instanceof CrudValidationError)
    return { status: 400, body: { title: "One or more validation errors occurred.", status: 400, errors: error.errors } };
  if (error instanceof CrudError) {
    const titles: Record<number, string> = { 403: "Forbidden", 404: "Not Found", 409: "Conflict" };
    return { status: error.status, body: { title: titles[error.status] ?? "Error", status: error.status, detail: error.message } };
  }
  console.error(error);
  return { status: 500, body: { title: "An error occurred.", status: 500 } };
}

export async function handleCrudRequest(session: CrudSession, request: CrudRequest): Promise<CrudResponse> {
  try {
    const parts = request.path.split("/").filter(Boolean).map(decodeURIComponent);
    const [pageId, second, third] = parts;
    const page = pageId ? session.engine.registry.get(pageId) : undefined;
    if (!page || parts.length > 3) return { status: 404, body: { title: "Not Found", status: 404 } };
    const service = session.page(page.id);
    const method = request.method.toUpperCase();
    const readOnlyApi = () => {
      if (page.apiReadOnly) throw new CrudForbiddenError(`'${page.id}' is read-only over the API.`);
    };
    const body = (request.body ?? {}) as Record<string, unknown>;

    if (method === "GET" && parts.length === 1) return { status: 200, body: await service.list(parsePageQuery(request.query)) };
    if (method === "GET" && second === "schema" && !third) return { status: 200, body: await service.schema() };
    if (method === "GET" && second === "lookup" && !third) {
      const ids = request.query.get("ids")?.split(",").filter(Boolean) ?? null;
      const take = Number(request.query.get("take") ?? 20);
      return { status: 200, body: await service.lookup(request.query.get("q"), ids, Number.isFinite(take) ? take : 20) };
    }
    if (method === "GET" && second === "unique" && !third) {
      const others: Record<string, string | null> = {};
      for (const [k, v] of request.query) if (k.startsWith("w.")) others[k.slice(2)] = v;
      return {
        status: 200,
        body: { unique: await service.isUnique(request.query.get("field") ?? "", request.query.get("value"), request.query.get("id") ?? undefined, others) },
      };
    }
    if (method === "GET" && second === "deleted" && !third) return { status: 200, body: await service.listDeleted(parsePageQuery(request.query)) };
    if (method === "GET" && second && !third) return { status: 200, body: await service.get(second) };
    if (method === "POST" && parts.length === 1) { readOnlyApi(); return { status: 201, body: await service.create(body) }; }
    if (method === "PUT" && second && !third) { readOnlyApi(); return { status: 200, body: await service.update(second, body) }; }
    if (method === "DELETE" && second && !third) { readOnlyApi(); await service.delete(second); return { status: 204 }; }
    if (method === "POST" && second && third === "restore") { readOnlyApi(); return { status: 200, body: await service.restore(second) }; }
    if (method === "DELETE" && second && third === "purge") { readOnlyApi(); await service.purge(second); return { status: 204 }; }
    return { status: 405, body: { title: "Method Not Allowed", status: 405 } };
  } catch (error) {
    return problem(error);
  }
}

export interface NodeHandlerOptions {
  /** Default "/api/crud". */
  basePath?: string;
  /** Who is calling. Plug in your authentication here (JWT, session cookie, ...). */
  resolveUser(req: IncomingMessage): CrudUser | Promise<CrudUser>;
  /** The active tenant. Default: resolveTenant(user, X-Tenant header). */
  resolveTenant?(req: IncomingMessage, user: CrudUser): TenantContext;
}

/** A node:http request listener for the engine. Returns false for paths outside the base path. */
export function createNodeHandler(engine: CrudEngine, options: NodeHandlerOptions) {
  const base = (options.basePath ?? "/api/crud").replace(/\/$/, "");
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!(url.pathname === base || url.pathname.startsWith(`${base}/`))) return false;
    const send = (response: CrudResponse) => {
      res.statusCode = response.status;
      if (response.body !== undefined) {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify(response.body));
      } else res.end();
    };
    try {
      const user = await options.resolveUser(req);
      let body: unknown;
      if (req.method === "POST" || req.method === "PUT") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const text = Buffer.concat(chunks).toString("utf8");
        try { body = text ? JSON.parse(text) : {}; } catch { send({ status: 400, body: { title: "The body isn't valid JSON.", status: 400 } }); return true; }
      }
      const header = req.headers["x-tenant"];
      const tenant = options.resolveTenant?.(req, user) ?? resolveTenant(user, Array.isArray(header) ? header[0] : header);
      const session = engine.session({ user, tenant });
      send(await handleCrudRequest(session, { method: req.method ?? "GET", path: url.pathname.slice(base.length), query: url.searchParams, body }));
    } catch (error) {
      send(problem(error));
    }
    return true;
  };
}
