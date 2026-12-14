import { evaluate, type Predicate } from "./predicate.js";

export type Row = Record<string, unknown>;

export interface StoreQuery {
  where: Predicate;
  orderBy?: { field: string; descending: boolean }[];
  skip?: number;
  take?: number;
}

/**
 * Persistence for the engine (C#: ICrudStore, implemented by Attritect.EntityFrameworkCore). A store receives a
 * filter tree, sort and paging and runs them where the data lives; the engine never loads a table to filter it.
 */
export interface CrudStore {
  find(table: string, query: StoreQuery): Promise<Row[]>;
  count(table: string, where: Predicate): Promise<number>;
  /** Adds a row. When the key is missing, the store assigns one. Returns the stored row. */
  insert(table: string, keyField: string, row: Row): Promise<Row>;
  update(table: string, keyField: string, key: unknown, row: Row): Promise<void>;
  remove(table: string, keyField: string, key: unknown): Promise<void>;
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1; // nulls first, as SQL Server does
  if (b === null || b === undefined) return 1;
  const x = a instanceof Date ? a.getTime() : a;
  const y = b instanceof Date ? b.getTime() : b;
  if (typeof x === "string" && typeof y === "string") return x < y ? -1 : x > y ? 1 : 0;
  return (x as number) < (y as number) ? -1 : (x as number) > (y as number) ? 1 : 0;
}

/** An in-memory store for tests, demos and prototypes. Rows are copied in and out, like a database. */
export class InMemoryStore implements CrudStore {
  private readonly tables = new Map<string, Row[]>();
  private readonly sequences = new Map<string, number>();

  private table(name: string): Row[] {
    let rows = this.tables.get(name);
    if (!rows) this.tables.set(name, (rows = []));
    return rows;
  }

  /** Puts rows straight into a table (seed data); bypasses the engine. */
  seed(table: string, keyField: string, rows: Row[]): void {
    for (const row of rows) void this.insertSync(table, keyField, row);
  }

  private insertSync(table: string, keyField: string, row: Row): Row {
    const copy = { ...row };
    const key = copy[keyField];
    if (key === undefined || key === null || key === 0 || key === "") {
      const next = (this.sequences.get(table) ?? 0) + 1;
      this.sequences.set(table, next);
      copy[keyField] = next;
    } else if (typeof key === "number") {
      this.sequences.set(table, Math.max(this.sequences.get(table) ?? 0, key));
    }
    if (this.table(table).some(r => r[keyField] === copy[keyField]))
      throw new Error(`Duplicate key '${String(copy[keyField])}' in '${table}'.`);
    this.table(table).push(copy);
    return { ...copy };
  }

  async find(table: string, query: StoreQuery): Promise<Row[]> {
    let rows = this.table(table).filter(r => evaluate(query.where, r));
    if (query.orderBy?.length) {
      rows = [...rows].sort((a, b) => {
        for (const o of query.orderBy!) {
          const c = compareValues(a[o.field], b[o.field]);
          if (c !== 0) return o.descending ? -c : c;
        }
        return 0;
      });
    }
    const start = query.skip ?? 0;
    const end = query.take === undefined ? undefined : start + query.take;
    return rows.slice(start, end).map(r => ({ ...r }));
  }

  async count(table: string, where: Predicate): Promise<number> {
    return this.table(table).filter(r => evaluate(where, r)).length;
  }

  async insert(table: string, keyField: string, row: Row): Promise<Row> {
    return this.insertSync(table, keyField, row);
  }

  async update(table: string, keyField: string, key: unknown, row: Row): Promise<void> {
    const rows = this.table(table);
    const index = rows.findIndex(r => r[keyField] === key);
    if (index < 0) throw new Error(`No row '${String(key)}' in '${table}'.`);
    rows[index] = { ...row, [keyField]: key };
  }

  async remove(table: string, keyField: string, key: unknown): Promise<void> {
    const rows = this.table(table);
    const index = rows.findIndex(r => r[keyField] === key);
    if (index >= 0) rows.splice(index, 1);
  }
}
