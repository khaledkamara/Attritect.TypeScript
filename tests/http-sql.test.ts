import { test } from "node:test";
import assert from "node:assert/strict";
import { and, compare, handleCrudRequest, or, toSql } from "../src/index.js";
import { newApp, poolsAll, user } from "./helpers.js";

test("HTTP: routes, query string and status codes", async () => {
  const { engine } = newApp();
  const session = engine.session({ user: user("k", poolsAll, ["1"]) });
  const call = (method: string, path: string, query = "", body?: unknown) =>
    handleCrudRequest(session, { method, path, query: new URLSearchParams(query), body });

  const created = await call("POST", "/pools", "", { name: "Smouha", cityId: 1, lengthMeters: 50 });
  assert.equal(created.status, 201);
  const id = (created.body as { id: number }).id;
  assert.equal((await call("GET", "/pools", "f.name=Smo&sort=name:asc&page=1&size=5")).status, 200);
  assert.equal(((await call("GET", "/pools", "f.lengthMeters.from=40")).body as { total: number }).total, 1);
  assert.equal((await call("GET", `/pools/${id}`)).status, 200);
  assert.equal((await call("GET", "/pools/999")).status, 404);
  assert.equal((await call("POST", "/pools", "", { name: "" })).status, 400);
  assert.equal((await call("GET", "/pools", "f.nope=1")).status, 400);
  assert.equal((await call("PUT", `/pools/${id}`, "", { name: "Smouha 2", cityId: 1 })).status, 200);
  assert.equal((await call("GET", "/cities/lookup", "q=cai")).status, 200);
  assert.deepEqual((await call("GET", "/pools/unique", "field=name&value=Smouha 2")).body, { unique: false });
  assert.equal((await call("DELETE", `/pools/${id}`)).status, 204);
  assert.equal(((await call("GET", "/pools/deleted")).body as { total: number }).total, 1);
  assert.equal((await call("DELETE", `/pools/${id}/purge`)).status, 403, "purge needs its own permission");
  assert.equal((await call("POST", "/cities", "", { name: "Giza" })).status, 403);
  assert.equal((await call("GET", "/nothing")).status, 404);
});

test("SQL translation is parameterized", () => {
  const { sql, params } = toSql(and(
    compare("isDeleted", "eq", false),
    compare("tenantId", "eq", 1),
    or(compare("name", "contains", "50%_off", { ignoreCase: true }), compare("id", "in", [1, 2])),
  ));
  assert.equal(sql, `("isDeleted" = $1) AND ("tenantId" = $2) AND ((LOWER("name") LIKE $3 ESCAPE '\\') OR ("id" IN ($4, $5)))`);
  assert.deepEqual(params, [false, 1, "%50\\%\\_off%", 1, 2]);
});
