import { test } from "node:test";
import assert from "node:assert/strict";
import { CrudConflictError, CrudForbiddenError, CrudNotFoundError, CrudValidationError } from "../src/index.js";
import { PoolModel, CityModel } from "../examples/pools/pages.js";
import { host, newApp, poolsAll, rejects, user } from "./helpers.js";

const tenant1 = user("khaled", poolsAll, ["1"]);
const tenant2 = user("mona", poolsAll, ["2"]);

test("permissions are deny by default", async () => {
  const { engine } = newApp();
  await rejects(engine.session({ user: user(null) }).page(PoolModel).list(), CrudForbiddenError);
  await rejects(engine.session({ user: user("x", [], ["1"]) }).page(PoolModel).list(), CrudForbiddenError);
  const viewer = engine.session({ user: user("x", ["crud:pools:view"], ["1"]) }).page(PoolModel);
  assert.equal((await viewer.list()).total, 0);
  await rejects(viewer.create({ name: "A", cityId: 1 }), CrudForbiddenError);
});

test("wildcards, the host role and explicit purge", async () => {
  const { engine } = newApp();
  const s = engine.session({ user: user("x", ["crud:*"], ["1"]) });
  assert.equal(await s.permissions.isAllowed("pools", "delete"), true);
  assert.equal(await s.permissions.isAllowed("pools", "purge"), false, "purge needs crud:pools:purge exactly");
  const h = engine.session({ user: host });
  assert.equal(await h.permissions.isAllowed("pools", "purge"), true);
});

test("create maps only fields, stamps tenant and audit, runs events", async () => {
  const { engine, store } = newApp();
  const pools = engine.session({ user: tenant1 }).page(PoolModel);
  const saved = await pools.create({ name: "  Smouha ", lengthMeters: 50, cityId: 1, code: "HACK", tenantId: 2, id: 99 } as never);
  assert.equal(saved.name, "Smouha");
  assert.match(saved.code, /^POOL-\d{3}$/, "server-set value comes from the event, not the caller");
  assert.notEqual(saved.id, 99);
  const [row] = await store.find("Pool", { where: { kind: "true" } });
  assert.equal(row.tenantId, 1, "the tenant comes from the caller, never the body");
  assert.equal(row.createdBy, "khaled");
  assert.deepEqual(row.createdAt, new Date("2026-12-14T10:00:00Z"));
  assert.equal(row.isDeleted, false);
});

test("tenants can't see or change each other's rows", async () => {
  const { engine } = newApp();
  const mine = await engine.session({ user: tenant1 }).page(PoolModel).create({ name: "Mine", cityId: 1 });
  const other = engine.session({ user: tenant2 }).page(PoolModel);
  assert.equal((await other.list()).total, 0);
  await rejects(other.get(mine.id), CrudNotFoundError);
  await rejects(other.update(mine.id, { name: "Stolen", cityId: 1 }), CrudNotFoundError);
  await rejects(other.delete(mine.id), CrudNotFoundError);
  assert.equal((await engine.session({ user: host }).page(PoolModel).list()).total, 1, "the host sees every tenant");
});

test("a forged tenant is refused and a tenant page needs an active tenant", async () => {
  const { engine } = newApp();
  const { resolveTenant } = await import("../src/index.js");
  assert.throws(() => resolveTenant(tenant1, "2"), CrudForbiddenError);
  const twoTenants = user("x", poolsAll, ["1", "2"]);
  await rejects(engine.session({ user: twoTenants }).page(PoolModel).list(), CrudForbiddenError, e => assert.match(e.message, /active tenant/));
  assert.equal((await engine.session({ user: twoTenants, tenant: resolveTenant(twoTenants, "2") }).page(PoolModel).list()).total, 0);
});

test("shared pages: everyone reads, only the host writes", async () => {
  const { engine } = newApp();
  const cities = engine.session({ user: user("x", ["crud:cities:*"], ["1"]) }).page(CityModel);
  assert.equal((await cities.list()).total, 2);
  await rejects(cities.create({ name: "Giza" }), CrudForbiddenError);
  const created = await engine.session({ user: host }).page(CityModel).create({ name: "Giza" });
  assert.equal(created.name, "Giza");
});

test("validation errors come back together, per field", async () => {
  const { engine } = newApp();
  const pools = engine.session({ user: tenant1 }).page(PoolModel);
  await rejects(pools.create({ name: "<script>", lengthMeters: 60, isIndoor: true, cityId: 42 }), CrudValidationError, e => {
    assert.deepEqual(Object.keys(e.errors).sort(), ["cityId", "lengthMeters", "name"]);
    assert.match(e.errors.lengthMeters[0], /Indoor pools/);
    assert.match(e.errors.cityId[0], /isn't a valid choice/);
  });
  await rejects(pools.create({ name: "", cityId: 1, lengthMeters: 5 }), CrudValidationError, e => {
    assert.match(e.errors.name[0], /Name is required/);
    assert.match(e.errors.lengthMeters[0], /between 10 and 100/);
  });
  await rejects(pools.create({ name: "X", cityId: 1, lengthMeters: "long" as never }), CrudValidationError, e =>
    assert.match(e.errors.lengthMeters[0], /must be a number/));
});

test("unique is per tenant by default and ignores the row being edited", async () => {
  const { engine } = newApp();
  const a = engine.session({ user: tenant1 }).page(PoolModel);
  const first = await a.create({ name: "Olympic", cityId: 1 });
  await rejects(a.create({ name: "Olympic", cityId: 2 }), CrudValidationError, e => assert.match(e.errors.name[0], /already used/));
  await a.update(first.id, { name: "Olympic", cityId: 2 });
  await engine.session({ user: tenant2 }).page(PoolModel).create({ name: "Olympic", cityId: 1 });
  assert.equal(await a.isUnique("name", "Olympic", null), false);
  assert.equal(await a.isUnique("name", "Olympic", first.id), true);
});

test("search operators, sort, paging and unknown filters", async () => {
  const { engine } = newApp();
  const pools = engine.session({ user: tenant1 }).page(PoolModel);
  for (const [name, lengthMeters, isIndoor] of [["Smouha", 50, false], ["Sporting", 25, true], ["Stanley", 33, false], ["Miami", 12, true]] as const)
    await pools.create({ name, lengthMeters, isIndoor, cityId: 1 });
  const between = await pools.list({ filters: { "lengthMeters.from": "20", "lengthMeters.to": "40" }, sort: [{ field: "lengthMeters", descending: true }] });
  assert.deepEqual(between.items.map(p => p.name), ["Stanley", "Sporting"]);
  assert.deepEqual((await pools.list({ filters: { name: "S" } })).items.map(p => p.name), ["Smouha", "Sporting", "Stanley"]);
  assert.deepEqual((await pools.list({ filters: { isIndoor: "true" } })).items.map(p => p.name), ["Miami", "Sporting"]);
  const page2 = await pools.list({ page: 2, size: 3 });
  assert.equal(page2.total, 4);
  assert.deepEqual(page2.items.map(p => p.name), ["Stanley"]);
  assert.equal((await pools.list({ size: 1000 })).size, 100, "size is capped");
  await rejects(pools.list({ filters: { code: "x" } }), CrudValidationError);
  await rejects(pools.list({ sort: [{ field: "code" }] }), CrudValidationError);
  await rejects(pools.list({ filters: { lengthMeters: "x" } }), CrudValidationError);
});

test("arabic normalization and case-insensitive search", async () => {
  const { engine } = newApp();
  const cities = engine.session({ user: user("x", ["crud:cities:view"], ["1"]) }).page(CityModel);
  assert.deepEqual((await cities.list({ filters: { name: "اسكندريه" } })).items.map(c => c.id), [1]);
  assert.deepEqual((await cities.list({ filters: { name: "CAIRO" } })).items.map(c => c.id), [2]);
});

test("restricted fields: hidden, not filterable, kept on save", async () => {
  const { engine } = newApp();
  const finance = engine.session({ user: user("f", [...poolsAll, "crud:pools:fees:view", "crud:pools:fees:edit"], ["1"]) }).page(PoolModel);
  const pool = await finance.create({ name: "Fee pool", cityId: 1, monthlyFee: 900 });
  assert.equal(pool.monthlyFee, 900);
  const staff = engine.session({ user: tenant1 }).page(PoolModel);
  assert.equal((await staff.get(pool.id)).monthlyFee, null);
  await rejects(staff.list({ sort: [{ field: "monthlyFee" }] }), CrudValidationError);
  await staff.update(pool.id, { name: "Fee pool 2", cityId: 1, monthlyFee: 1 });
  assert.equal((await finance.get(pool.id)).monthlyFee, 900, "a caller without edit keeps the stored value");
  const schema = await staff.schema();
  assert.ok(!schema.fields.some(f => f.name === "monthlyFee"));
  assert.ok((await finance.schema()).fields.some(f => f.name === "monthlyFee" && !f.readOnly));
});

test("soft delete, restore and purge", async () => {
  const { engine, store } = newApp();
  const admin = engine.session({ user: user("a", [...poolsAll, "crud:pools:purge"], ["1"]) }).page(PoolModel);
  const pool = await admin.create({ name: "Old", cityId: 1 });
  await admin.delete(pool.id);
  assert.equal((await admin.list()).total, 0);
  assert.equal((await admin.listDeleted()).total, 1);
  assert.equal((await store.find("Pool", { where: { kind: "true" } }))[0].deletedBy, "a");
  await admin.restore(pool.id);
  assert.equal((await admin.list()).total, 1);
  await admin.delete(pool.id);
  await admin.purge(pool.id);
  assert.equal(await store.count("Pool", { kind: "true" }), 0);
});

test("a city still used by a pool can't be deleted", async () => {
  const { engine } = newApp();
  await engine.session({ user: tenant1 }).page(PoolModel).create({ name: "P", cityId: 2 });
  const cities = engine.session({ user: host }).page(CityModel);
  await rejects(cities.delete(2), CrudConflictError);
  await cities.delete(1);
});

test("schema describes columns, search, fields, lookups and permissions", async () => {
  const { engine } = newApp();
  const schema = await engine.session({ user: user("v", ["crud:pools:view", "crud:cities:view"], ["1"]) }).page(PoolModel).schema();
  assert.deepEqual(schema.permissions, { view: true, create: false, update: false, delete: false, restore: false, purge: false });
  assert.equal(schema.softDelete, true);
  const city = schema.fields.find(f => f.name === "cityId")!;
  assert.equal(city.input, "select");
  assert.equal(city.lookup?.page, "cities");
  assert.equal(city.lookup?.options?.length, 2);
  const name = schema.fields.find(f => f.name === "name")!;
  assert.deepEqual([name.required, name.maxLength, name.pattern, name.unique], [true, 100, "^[^<>]*$", true]);
  assert.deepEqual(schema.defaultSort, [{ name: "name", dir: "asc" }]);
  assert.equal(schema.rowActions[0].navigate, "/pools/{id}/schedule");
  assert.ok(!schema.fields.some(f => f.name === "code"), "server-set values aren't form fields");
});
