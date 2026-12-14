import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CrudEngine, CrudPage, Field, Grid, InMemoryStore, Key, Lookup, OwnRows, PageDefinitionError, Search, ServerSet,
  ValueType, type Constructor,
} from "../src/index.js";

class Thing { id = 0; name = ""; size = 0; isDeleted = false; }

function failsWith(code: string, ...models: Constructor[]) {
  assert.throws(() => new CrudEngine({ store: new InMemoryStore() }).addPages(...models).verify(),
    (e: unknown) => e instanceof PageDefinitionError && e.code === code, `expected ${code}`);
}

test("CRUD003: every model property maps to the entity", () => {
  @CrudPage("t", { entity: Thing }) class M { id = 0; colour = ""; }
  failsWith("CRUD003", M);
});

test("CRUD004: contains needs text", () => {
  @CrudPage("t", { entity: Thing }) class M { id = 0; @Search("contains") size = 0; }
  failsWith("CRUD004", M);
});

test("CRUD002: a key is needed, and only one", () => {
  @CrudPage("t", { entity: Thing }) class NoKey { name = ""; }
  @CrudPage("u", { entity: Thing }) class TwoKeys { @Key id = 0; @Key name = ""; }
  failsWith("CRUD002", NoKey);
  failsWith("CRUD002", TwoKeys);
});

test("CRUD006, CRUD010, CRUD014, CRUD018, CRUD020, CRUD008", () => {
  @CrudPage("t", { entity: Thing, defaultSort: "weight desc" }) class BadSort { id = 0; }
  failsWith("CRUD006", BadSort);
  @CrudPage("same", { entity: Thing }) class A { id = 0; }
  @CrudPage("same", { entity: Thing }) class B { id = 0; }
  failsWith("CRUD010", A, B);
  @CrudPage("o", { entity: Thing }) @OwnRows class Own { id = 0; }
  failsWith("CRUD014", Own);
  @CrudPage("s", { entity: Thing }) class SS { id = 0; @ServerSet @Field() name = ""; }
  failsWith("CRUD018", SS);
  class Loose { id = 0; note: string | null = null; }
  @CrudPage("l", { entity: Loose }) class Unknown { id = 0; note: string | null = null; }
  failsWith("CRUD020", Unknown);
  @CrudPage("l2", { entity: Loose }) class Known { id = 0; @ValueType("string") @Grid() note: string | null = null; }
  new CrudEngine({ store: new InMemoryStore() }).addPages(Known).verify();
  class NotAPage {}
  @CrudPage("lk", { entity: Thing }) class Lk { id = 0; @Lookup(() => NotAPage as Constructor) @Field() size = 0; }
  failsWith("CRUD008", Lk);
});

test("soft delete is chosen from the entity's flag", () => {
  @CrudPage("t", { entity: Thing }) class M { id = 0; }
  const engine = new CrudEngine({ store: new InMemoryStore() }).addPages(M);
  assert.equal(engine.registry.get("t")!.isSoftDelete, true);
  assert.equal(engine.registry.get("t")!.key.kind, "number");
});
