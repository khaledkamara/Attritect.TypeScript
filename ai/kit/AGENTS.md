# AGENTS.md: working on an Attritect.TypeScript project

This project is built on **attritect**, a decorator-driven CRUD engine for TypeScript (a port of Attritect for .NET).
Read this file before changing code. It has everything a typical feature needs: you don't need to open the files in
`node_modules/attritect`.

## How it works (30 seconds)

A **page** is one class with `@CrudPage`. Its decorators describe the list (`@Grid`), the filters (`@Search`), the
writable fields (`@Field`) and the validation (`@Required`, `@SafeText`, `@Unique`, ...). From those classes the engine
serves the whole API at `/api/crud/{page}`: list with filters, sort and paging, get, create, update, delete, schema and
lookups. On every operation it enforces permissions (deny by default), the tenant, lookups and validation, and answers
400 / 403 / 404 / 409 itself.

The entity (what is stored) is a plain class. The page model maps to it **by property name**.

## Rules

**Do**

- One `@CrudPage` class per screen, plus its entity class. Business rules go in a `CrudPageEvents<Model>` subclass.
- Give every property an initial value. A property that starts as `null` needs `@ValueType("number" | "string" |
  "boolean" | "date")`, or `verify()` stops with CRUD020.
- Mark every writable property with `@Field()`. Only `@Field` properties are ever written from a request.
- Keep the template's `src/server.ts` and sign-in. Change only the pages, their events and the registration in
  `src/app.ts`.
- Build with `npm run build` when you need the compiler. Run `npm test` once when the change is written, and again
  only to confirm a fix.

**Don't** (the engine already does it, and tested)

- Don't write routing, request parsing, list/filter/sort/paging code, a repository or a service for CRUD.
- Don't add tenant filters, tenant stamping or permission checks to pages or events. An `id` or `tenantId` in a
  request body is already ignored; don't strip it yourself.
- Don't check that a lookup id exists or belongs to the tenant: the engine answers 400 on that field.
- Don't check "is it still used" before a delete: the engine answers 409 when lookups point to the row.
- Don't put `@Field` on the key or the tenant property (CRUD022).

## Page model reference

```ts
import { CrudPage, Field, Grid, Lookup, Pattern, Range, Required, SafeText, Search, ServerSet, Unique, ValueType } from "attritect";

export class Product {                     // entity: what is stored
  id = 0;
  tenantId: number | null = null;          // has tenantId => a tenant page (multiTenancy: true in app.ts)
  name = "";
  brandId: number | null = null;
  kind = "Physical";
  weightKg: number | null = null;
  state = "Draft";
  reorderLevel = 5;                        // initial value = default for new rows
}

@CrudPage("products", { entity: Product, title: "Products", defaultSort: "name" })
export class ProductModel {
  id = 0;                                  // the key: "id", or mark one property @Key
  @ValueType("number") tenantId: number | null = null;   // in responses; set by the engine; never @Field

  @Grid({ sortable: true }) @Search("contains") @Field() @Required() @SafeText(200) @Unique()
  name = "";

  @Grid() @Search("eq") @Field({ label: "Brand" }) @Required() @Lookup(() => BrandModel) @ValueType("number")
  brandId: number | null = null;

  @Grid() @Search("eq") @Field() @Required() @Pattern(/^(Physical|Digital)$/, "Kind must be Physical or Digital.")
  kind = "Physical";

  @Grid() @Field() @Range(0.01, 1000) @ValueType("number")
  weightKg: number | null = null;          // optional: no @Required; rules skip null values

  @Grid() @Search("eq") @Field() @Required() @Pattern(/^(Draft|Listed|Retired)$/, "State must be Draft, Listed or Retired.")
  state = "Draft";

  @Grid() @Field() @Range(0, 10000)
  reorderLevel = 5;
}
```

| Decorator | Meaning |
|---|---|
| `@CrudPage(id, { entity, title, defaultSort, tenancy })` | A page at `/api/crud/{id}`. `tenancy`: `"auto"` (tenant when the entity has `tenantId`), `"tenant"`, `"shared"`, `"sharedWithTenantRows"` |
| `@Grid({ sortable })` | Returned in lists; `sortable` allows `sort=field:asc` |
| `@Search(op)` | Allows `f.{field}=value`. `"contains"`, `"startsWith"` (text), `"eq"`, `"between"` (`f.x.from`, `f.x.to`), `"in"` |
| `@Field({ label })` | Writable on create and update |
| `@Required()`, `@MaxLength(n)`, `@MinLength(n)`, `@Range(min, max)`, `@Pattern(regex, msg)`, `@Email()` | Validation; all errors come back together as one 400 keyed by field |
| `@SafeText(n)` | Max length n and no HTML, for free text |
| `@Unique()` | Unique within the tenant (`{ perTenant: false }`: across all tenants) |
| `@Lookup(() => OtherModel)` | A foreign key to another page; checked inside the tenant |
| `@ServerSet` | Returned but never written from a request (no `@Field`); set it in an event |
| `@ValueType(kind)` | Runtime type for a property whose initial value is `null` |
| `@Restricted(name)`, `@OwnRows`, `@ScopeBy(prop, claim)`, `@RowAction(id)` | Field permissions, own rows only, row scope by claim, row buttons |

Text filters ignore case when `src/app.ts` sets `caseInsensitiveText: true` (it does in the template). A choice field
(a fixed set of values) is a string with `@Pattern(/^(A|B|C)$/, ...)`. A master-detail child is a page with a
`@Lookup` to the parent and `@Search("eq")` on it: the parent's children are `GET /api/crud/{child}?f.parentId=5`.

## Business rules: page events

```ts
import { and, compare, CrudPageEvents, type Creating, type CrudStore, type Updating, type Validating } from "attritect";

const isSet = (v: unknown) => v !== null && v !== undefined && v !== "";

export class ProductEvents extends CrudPageEvents<ProductModel> {
  constructor(private readonly store: CrudStore) { super(); }

  // Runs on create and update, after the decorator checks. e.isNew tells which; e.id is the row's id on update.
  override async onValidating(e: Validating<ProductModel>) {
    const m = e.model;
    if (m.kind === "Physical" && !isSet(m.weightKg)) e.addError("weightKg", "Weight is required for a physical product.");
    if (m.kind === "Digital" && isSet(m.weightKg)) e.addError("weightKg", "A digital product has no weight.");
    // A rule that reads another page: e.id is already inside the caller's tenant, so its children are too.
    if (!e.isNew && m.state === "Listed" && (await this.store.count("Review", compare("productId", "eq", e.id))) === 0)
      e.addError("state", "A product can't be listed until it has a review.");
  }

  // Set values the server decides (here: every new product starts as Draft, whatever the request says).
  override onCreating(e: Creating<ProductModel>) { e.model.state = "Draft"; }
}

export class ReviewEvents extends CrudPageEvents<ReviewModel> {
  constructor(private readonly store: CrudStore) { super(); }

  // onCreating runs after the lookup check, so productId is a row of the caller's tenant.
  override async onCreating(e: Creating<ReviewModel>) {
    const [product] = await this.store.find("Product", { where: compare("id", "eq", e.model.productId), take: 1 });
    e.model.state = product?.kind === "Digital" ? "Open" : "Pending";   // a value that depends on another row
    await this.onePerEmail(e, null);
  }
  override async onUpdating(e: Updating<ReviewModel>) { await this.onePerEmail(e, e.id); }

  // Uniqueness with a condition (one open review per email per product), which @Unique can't say.
  private async onePerEmail(e: Creating<ReviewModel> | Updating<ReviewModel>, exceptId: unknown) {
    const where = and(
      compare("productId", "eq", e.model.productId),
      compare("email", "eq", e.model.email, { ignoreCase: true }),
      compare("state", "in", ["Open", "Pending"]),
      exceptId === null ? null : compare("id", "ne", exceptId),
    );
    if ((await this.store.count("Review", where)) > 0) e.addError("email", "This email already has an open review.");
  }
}
```

- `e.addError(field, message)` in any "before" event (`onValidating`, `onCreating`, `onUpdating`, `onDeleting`)
  makes a 400 keyed by that field. `e.cancel(reason)` stops the operation: 403 on reads, 409 on writes.
- `e.model` is the page model after the request's `@Field` values were applied. Changes to it in `onCreating` /
  `onUpdating` are saved.
- `this.store` reads tables by **entity class name** (`"Review"`) and entity property names. It does **not** filter by
  tenant: start from an id the engine has already checked (`e.id`, a `@Lookup` value in `onCreating` / `onUpdating`).
  `compare(field, op, value)` ops: `eq ne gt gte lt lte contains startsWith in isNull`; combine with `and(...)`,
  `or(...)` (null items are skipped).
- Register events in `src/app.ts`:

```ts
const engine = new CrudEngine({ store, options: { multiTenancy: true, caseInsensitiveText: true } })
  .addPages(BrandModel, ProductModel, ReviewModel)
  .addEvents(ProductModel, new ProductEvents(store))
  .addEvents(ReviewModel, new ReviewEvents(store))
  .verify();                                    // checks every page at startup (CRUDxxx errors below)
```

## Tests

Test the rules through a session: it runs the same pipeline as the HTTP API (permissions, tenant, validation,
events) and is faster to write. Keep one small HTTP test file for the sign-in headers.

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { CrudNotFoundError, CrudValidationError } from "attritect";
import { createApp } from "../src/app.js";

const as = (engine: ReturnType<typeof createApp>["engine"], tenant: number, permissions = ["crud:*"]) =>
  engine.session({ user: { id: `u${tenant}`, claims: { permission: permissions, tenant: [String(tenant)] } },
                   tenant: { tenantId: tenant, isHost: false } });

test("a digital product can't have a weight", async () => {
  const { engine } = createApp();
  const a = as(engine, 1);
  const brand = await a.page("brands").create({ name: "Acme" }) as { id: number };
  await assert.rejects(a.page("products").create({ name: "E-book", brandId: brand.id, kind: "Digital", weightKg: 1 }),
    (e: unknown) => e instanceof CrudValidationError && "weightKg" in e.errors);
});

test("another tenant can't read the row", async () => {
  const { engine } = createApp();
  const brand = await as(engine, 1).page("brands").create({ name: "Acme" }) as { id: number };
  await assert.rejects(as(engine, 2).page("brands").get(brand.id), CrudNotFoundError);
});
```

Service methods: `list({ filters: { name: "x" }, sort: [{ field: "name", descending: true }], page, size })`,
`get(id)`, `create(body)`, `update(id, body)`, `delete(id)`. Errors: `CrudValidationError` (400, `.errors` by field),
`CrudForbiddenError` (403), `CrudNotFoundError` (404), `CrudConflictError` (409).

## When verify() stops with CRUDxxx

| Code | Usual fix |
|---|---|
| CRUD001 | Add `entity: X` to `@CrudPage` |
| CRUD002 | Give the model one key: `id`, or one `@Key` |
| CRUD003 | The property isn't on the entity: fix the name |
| CRUD004 | `contains` / `startsWith` work on text only: use `eq`, `between` or `in` |
| CRUD006 | `defaultSort` names a property that isn't on the page |
| CRUD008 | `@Lookup` points to a class that isn't a registered page: add it to `addPages` |
| CRUD018 | `@ServerSet` goes without `@Field` |
| CRUD020 | A property starts as `null`: add `@ValueType(...)` |
| CRUD021 | The entity needs `tenantId`, or set `multiTenancy: true` |
| CRUD022 | Remove `@Field` from `tenantId` |
| CRUD023 | A lookup's type differs from the target page's key type |
