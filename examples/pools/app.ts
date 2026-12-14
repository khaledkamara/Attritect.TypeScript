import { CrudEngine, InMemoryStore } from "../../src/index.js";
import { City, CityModel, Pool, PoolEvents, PoolModel } from "./pages.js";

/** Builds the sample engine (C#: AddCrudEngine(...).UseEntityFrameworkCore<AppDbContext>()). */
export function createApp() {
  const store = new InMemoryStore();
  store.seed("City", "id", [{ ...new City(), id: 1, name: "الإسكندرية" }, { ...new City(), id: 2, name: "Cairo" }]);
  const engine = new CrudEngine({ store, options: { multiTenancy: true, caseInsensitiveText: true } })
    .addPages(CityModel, PoolModel)
    .addEvents(PoolModel, new PoolEvents())
    .verify();
  return { engine, store, Pool };
}
