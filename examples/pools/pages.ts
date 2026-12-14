/**
 * The sample screens: a shared City list and a tenant-owned Pool screen with a lookup, a restricted fee,
 * a server-set code and soft delete. Compare with the C# page model in Attritect's README.
 */
import {
  CrudPage, CrudPageEvents, Field, Grid, Key, Lookup, Range, Required, Restricted, RowAction, SafeText,
  Search, ServerSet, Unique, ValueType, type Creating, type Validating,
} from "../../src/index.js";

// ------------------------------------------------------------ entities (what is stored)

export class City {
  id = 0;
  name = "";
}

export class Pool {
  id = 0;
  tenantId: number | null = null;
  code = "";
  name = "";
  lengthMeters = 25;
  isIndoor = false;
  cityId = 0;
  monthlyFee: number | null = null;
  isDeleted = false;
  createdAt: Date | null = null;
  createdBy: string | null = null;
  modifiedAt: Date | null = null;
  modifiedBy: string | null = null;
  deletedAt: Date | null = null;
  deletedBy: string | null = null;
}

// ------------------------------------------------------------ page models (what the screen is)

@CrudPage("cities", { entity: City, title: "Cities", itemTitle: "City", tenancy: "shared" })
export class CityModel {
  @Key @Grid({ title: "Code", sortable: true })
  id = 0;

  @Grid({ sortable: true }) @Search("contains", { case: "insensitive", normalization: "arabic" }) @Field()
  @Required() @SafeText(100) @Unique({ perTenant: false })
  name = "";
}

@CrudPage("pools", { entity: Pool, title: "Pools", itemTitle: "Pool", defaultSort: "name" })
@RowAction("schedule", { label: "Schedule", icon: "calendar", navigate: "/pools/{id}/schedule" })
export class PoolModel {
  id = 0;

  @Grid({ title: "Code" }) @ServerSet
  code = "";

  @Grid({ sortable: true }) @Search("contains") @Field({ placeholder: "e.g. Smouha Olympic" })
  @Required() @SafeText(100) @Unique()
  name = "";

  @Grid({ title: "Length (m)", sortable: true }) @Search("between") @Field() @Range(10, 100)
  lengthMeters = 25;

  @Grid({ title: "Indoor" }) @Search("eq") @Field()
  isIndoor = false;

  @Grid({ title: "City" }) @Field({ label: "City" }) @Required() @Lookup(() => CityModel, { preload: true })
  cityId = 0;

  /** Only callers with crud:pools:fees:view see it, crud:pools:fees:edit change it. */
  @Grid({ title: "Monthly fee", format: "N2" }) @Field({ label: "Monthly fee" }) @Range(0, 100000)
  @Restricted("fees") @ValueType("number")
  monthlyFee: number | null = null;
}

// ------------------------------------------------------------ page rules (C#: CrudPageEvents<PoolModel>)

let sequence = 0;

export class PoolEvents extends CrudPageEvents<PoolModel> {
  override onValidating(e: Validating<PoolModel>): void {
    if (e.model.isIndoor && e.model.lengthMeters > 50)
      e.addError("lengthMeters", "Indoor pools are at most 50 m long.");
  }

  override onCreating(e: Creating<PoolModel>): void {
    e.model.code = `POOL-${String(++sequence).padStart(3, "0")}`;
    e.model.name = e.model.name.trim();
  }
}

