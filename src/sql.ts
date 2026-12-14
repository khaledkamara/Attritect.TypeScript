import type { Predicate } from "./predicate.js";

/**
 * Translates a predicate into a parameterized SQL WHERE clause, to show how a SQL store would run the engine's
 * queries (C#: EF Core does this from expression trees). Column names come from page metadata, never from callers.
 * Placeholders are $1, $2, ... (PostgreSQL style). Arabic normalization is left to the store (a SQL function).
 */
export function toSql(predicate: Predicate, quote: (name: string) => string = n => `"${n}"`): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const param = (value: unknown) => { params.push(value); return `$${params.length}`; };
  const escapeLike = (text: string) => text.replace(/[\\%_]/g, m => `\\${m}`);

  const visit = (p: Predicate): string => {
    switch (p.kind) {
      case "true": return "1 = 1";
      case "false": return "1 = 0";
      case "and": return p.items.map(i => `(${visit(i)})`).join(" AND ");
      case "or": return p.items.map(i => `(${visit(i)})`).join(" OR ");
      case "not": return `NOT (${visit(p.item)})`;
      case "compare": {
        const column = p.ignoreCase ? `LOWER(${quote(p.field)})` : quote(p.field);
        const value = (v: unknown) => (p.ignoreCase && typeof v === "string" ? v.toLowerCase() : v);
        switch (p.op) {
          case "isNull": return `${quote(p.field)} IS ${p.value ? "" : "NOT "}NULL`;
          case "eq": return p.value === null ? `${quote(p.field)} IS NULL` : `${column} = ${param(value(p.value))}`;
          case "ne": return p.value === null ? `${quote(p.field)} IS NOT NULL` : `${column} <> ${param(value(p.value))}`;
          case "gt": return `${column} > ${param(value(p.value))}`;
          case "gte": return `${column} >= ${param(value(p.value))}`;
          case "lt": return `${column} < ${param(value(p.value))}`;
          case "lte": return `${column} <= ${param(value(p.value))}`;
          case "contains": return `${column} LIKE ${param(`%${escapeLike(String(value(p.value)))}%`)} ESCAPE '\\'`;
          case "startsWith": return `${column} LIKE ${param(`${escapeLike(String(value(p.value)))}%`)} ESCAPE '\\'`;
          case "in": {
            const values = p.value as unknown[];
            return values.length === 0 ? "1 = 0" : `${column} IN (${values.map(v => param(value(v))).join(", ")})`;
          }
        }
      }
    }
  };
  return { sql: visit(predicate), params };
}
