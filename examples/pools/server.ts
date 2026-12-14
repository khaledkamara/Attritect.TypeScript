/**
 * A runnable demo: node dist/examples/pools/server.js, then for example
 *
 *   curl -H "x-user: khaled" -H "x-permissions: crud:pools:*,crud:cities:view" -H "x-tenants: 1" \
 *        "http://localhost:3000/api/crud/pools/schema"
 *
 * DEMO ONLY: the caller is read from plain headers. Replace resolveUser with real authentication.
 */
import { createServer } from "node:http";
import { createNodeHandler, type CrudUser } from "../../src/index.js";
import { createApp } from "./app.js";

const { engine } = createApp();
const list = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value.join(",") : value ?? "").split(",").map(s => s.trim()).filter(Boolean);

const handler = createNodeHandler(engine, {
  resolveUser(req): CrudUser {
    const id = req.headers["x-user"];
    if (typeof id !== "string" || id === "") return { id: null };
    return {
      id,
      roles: list(req.headers["x-roles"]),
      claims: { permission: list(req.headers["x-permissions"]), tenant: list(req.headers["x-tenants"]) },
    };
  },
});

const port = Number(process.env.PORT ?? 3000);
createServer(async (req, res) => {
  if (!(await handler(req, res))) { res.statusCode = 404; res.end(); }
}).listen(port, () => console.log(`attritect-ts sample on http://localhost:${port}/api/crud/pools`));
