import { CrudEngine, CrudForbiddenError, CrudNotFoundError, CrudValidationError, InMemoryStore, type CrudUser } from "../src/index.js";
import { City, CityModel, PoolEvents, PoolModel } from "../examples/pools/pages.js";
import assert from "node:assert/strict";

export function user(id: string | null, permissions: string[] = [], tenants: string[] = [], roles: string[] = [], extra: Record<string, string[]> = {}): CrudUser {
  return { id, roles, claims: { permission: permissions, tenant: tenants, ...extra } };
}

export const host = user("admin", [], [], ["host"]);
export const poolsAll = ["crud:pools:*", "crud:cities:view"];

export function newApp() {
  const store = new InMemoryStore();
  store.seed("City", "id", [{ ...new City(), id: 1, name: "الإسكندرية" }, { ...new City(), id: 2, name: "Cairo" }]);
  const engine = new CrudEngine({ store, options: { multiTenancy: true }, now: () => new Date("2026-12-14T10:00:00Z") })
    .addPages(CityModel, PoolModel)
    .addEvents(PoolModel, new PoolEvents())
    .verify();
  return { engine, store };
}

export async function rejects<E extends Error>(promise: Promise<unknown>, type: new (...a: any[]) => E, check?: (e: E) => void) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof type, `expected ${type.name}, got ${String(error)}`);
    check?.(error as E);
    return;
  }
  assert.fail(`expected ${type.name}, but it succeeded`);
}

export { CrudForbiddenError, CrudNotFoundError, CrudValidationError };
