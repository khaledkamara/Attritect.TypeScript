# attritect-ts

A TypeScript port of the page model pattern from [Attritect](https://github.com/khaledkamara/Attritect):
each CRUD screen is one decorated class, and one generic engine runs every screen, with permissions, tenant
isolation, row rules, validation and soft delete enforced in one place.

```ts
@CrudPage("pools", { entity: Pool, title: "Pools", itemTitle: "Pool", defaultSort: "name" })
export class PoolModel {
  id = 0;

  @Grid({ sortable: true }) @Search("contains") @Field()
  @Required() @SafeText(100) @Unique()
  name = "";

  @Grid({ title: "Length (m)", sortable: true }) @Search("between") @Field() @Range(10, 100)
  lengthMeters = 25;

  @Grid({ title: "City" }) @Field({ label: "City" }) @Required() @Lookup(() => CityModel, { preload: true })
  cityId = 0;

  @Grid() @Field() @Restricted("fees") @ValueType("number")
  monthlyFee: number | null = null;
}
```

```ts
const engine = new CrudEngine({ store: new InMemoryStore(), options: { multiTenancy: true } })
  .addPages(CityModel, PoolModel)
  .addEvents(PoolModel, new PoolEvents())
  .verify();

const pools = engine.session({ user }).page(PoolModel);   // one session per request
await pools.list({ filters: { name: "smo" }, sort: [{ field: "name" }], page: 1, size: 20 });
await pools.create({ name: "Smouha", cityId: 1 });
await pools.schema();                                       // JSON any UI can render
```

The same routes as the C# library, through `createNodeHandler` (node:http) or the framework-agnostic `handleCrudRequest`:

```
GET    /api/crud/pools?f.name=smo&sort=name:asc&page=1&size=20
GET    /api/crud/pools/5            POST /api/crud/pools        PUT /api/crud/pools/5     DELETE /api/crud/pools/5
GET    /api/crud/pools/schema       GET  /api/crud/pools/lookup GET /api/crud/pools/deleted
POST   /api/crud/pools/5/restore    DELETE /api/crud/pools/5/purge
```

## Run it

Needs Node 20 or later. No runtime dependencies; TypeScript 5.9 is the only dev dependency.

```bash
npm install
npm test          # builds, then runs 25 tests with Node's built-in test runner
npm run check     # the startup checks on the sample pages, as a CI step
npm run example   # the sample API on http://localhost:3000/api/crud/pools
```

The sample server reads the caller from plain headers (demo only):

```bash
curl -H "x-user: khaled" -H "x-permissions: crud:pools:*,crud:cities:view" -H "x-tenants: 1" \
     http://localhost:3000/api/crud/pools/schema
```

## How the C# concepts map

| C# (Attritect) | TypeScript (this port) |
|---|---|
| Attributes (`[CrudPage]`, `[Grid]`, `[Field]`, `[Search]`, `[Unique]`, `[Lookup]`, `[Restricted]`, `[ServerSet]`, `[OwnRows]`, `[ScopeBy]`, `[RowAction]`, `[Filter]`, `[Key]`) | Standard TC39 decorators with the same names, recorded in `Symbol.metadata` (no `reflect-metadata`, no `experimentalDecorators`) |
| DataAnnotations (`[Required]`, `[MaxLength]`, `[Range]`, `[SafeText]`, ...) | `@Required()`, `@MaxLength()`, `@MinLength()`, `@Range()`, `@SafeText()`, `@Pattern()`, `@Email()` |
| Reflection over CLR property types | The engine creates a model and an entity and reads each property's initial value; `@ValueType("number")` where there is none |
| `typeof(CityModel)` in `[Lookup]` | `@Lookup(() => CityModel)`, a thunk so pages can refer to pages declared later |
| `CrudService<TModel, TEntity>` | `CrudService<T>`, one generic class for every page |
| DI scope per request (`ICrudUser`, `ITenantContext`, `CrudAccess`) | `engine.session({ user, tenant })` |
| `ClaimsPermissionProvider`, deny by default, `crud:{page}:{action}`, `crud:{page}:*`, `crud:*`, host role, explicit purge | `ClaimsPermissionProvider`, same rules and claim strings |
| `HttpTenantContext` (forged tenant = 403) | `resolveTenant(user, requested)` |
| Tenancy `Auto`, `Tenant`, `Shared`, `SharedWithTenantRows` | `"auto"`, `"tenant"`, `"shared"`, `"sharedWithTenantRows"`, same read and write scopes |
| `ICrudRowRule<TEntity>` (expression) | `engine.addRowRule(Entity, ctx => predicate)` |
| LINQ expression trees translated to SQL by EF Core | A small filter tree (`Predicate`) that each store translates; `toSql()` shows the parameterized SQL, `InMemoryStore` evaluates it |
| `ICrudStore` / Attritect.EntityFrameworkCore | `CrudStore` interface; `InMemoryStore` included |
| `CrudPageEvents<TModel>` (`OnCreatingAsync`, `Cancel`, `AddError`, `AddFilter`) | `CrudPageEvents<T>` (`onCreating`, `cancel`, `addError`, `addFilter`, `acceptFilter`) |
| `ICrudBehavior<TModel>` | `engine.use({ around(ctx, next) })` |
| `PageSchema` | `PageSchema`, same sections (columns, search, fields, lookups, permissions, row actions, default sort) |
| Roslyn analyzers CRUD001 to CRUD019 | The same checks with the same codes, run when a page is added; `npm run check` runs them in CI |

## What differs from C#

- **Build-time checks run at startup.** TypeScript has no analyzers that see decorators while you type, so the
  CRUD0xx rules throw `PageDefinitionError` when the engine starts, and `npm run check` runs them in CI. An ESLint
  rule could move some of them into the editor later. There are no code fixes.
- **Types come from values.** TypeScript erases types, so a property needs an initial value (on the model or the
  entity) or `@ValueType(...)`. A property with neither fails with CRUD020, which is new in this port.
- **Permissions are checked in the service by default.** In C# the HTTP controllers check them and the service
  check is opt-in (`EnforcePermissionsInService`). Here `enforcePermissionsInService` defaults to true, so code that
  calls the service directly is deny-by-default too.
- **Text search is case-sensitive by default.** C# follows the database collation, which on SQL Server usually
  ignores case. Set `caseInsensitiveText: true` (the sample does) or `@Search("contains", { case: "insensitive" })`.
- **Delete checks references on every delete.** C# checks `[Lookup]` references before a soft delete and leaves
  hard deletes to the database's foreign keys; the in-memory store has none, so this port checks both.
- **Not ported yet:** `[Parent]` master-detail pages, `[Computed]` values, read models (`ReadEntity`), choices from
  enums, localization and Arabic digits, `CrudUnitOfWork` transactions, per-tenant databases, the Permissions
  package (roles stored in the database) and an EF-style SQL store. The filter tree and `toSql()` are the starting
  point for a PostgreSQL, SQL Server or Drizzle/Kysely store.

## Layout

```
src/decorators.ts   the page model decorators
src/metadata.ts     page metadata and the startup checks (CRUD0xx)
src/security.ts     users, tenants, permissions, field and row access
src/engine.ts       CrudEngine, CrudSession, CrudService
src/predicate.ts    the filter tree, Arabic normalization, in-memory evaluation
src/sql.ts          filter tree to parameterized SQL
src/store.ts        CrudStore and InMemoryStore
src/events.ts       page events and behaviors
src/schema.ts       the JSON page schema
src/http.ts         the HTTP API (framework-agnostic, plus node:http)
examples/pools/     the City and Pool sample screens, server and check script
tests/              25 tests (node:test)
```

MIT, like Attritect.
