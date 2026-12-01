/**
 * D1 tables of labelled data. A table says which declaration each column belongs to, which
 * column names the subject, and how old a row is. Reads label what they return; writes accept
 * what the column's declaration allows; deletion and retention go by the columns.
 */
import type { SubjectId, SubjectKind } from "@consentedge/schema";
import { ConfigurationError } from "../errors.ts";
import { dropHoldingsAt, NO_REF, ownerOf, refOf, storeTarget } from "../holdings.ts";
import type { Instance } from "../instance.ts";
import { isLabelled, reveal, seal, type Labelled } from "../labelled.ts";
import type { Refused } from "../refused.ts";
import type { BuildDeclaration, DeclarationId, Reach } from "../register.ts";
import { currentScope } from "../scope.ts";
import { bindingOf, requireIdentifier, requireRegistered, Store, subjectKey } from "./store.ts";
import { admit, hold, type Written } from "./write.ts";

/** A column of a table: the declaration its data belongs to and the type of its values. */
export interface Column<out T, out D extends string> {
  readonly declaration: D;
  readonly notNull: boolean;
  /** Type-only: the type of the column's values. Does not exist at run time. */
  readonly type?: T;
}

function column<T, D extends string>(declaration: D, constraint?: "not null"): Column<T, D> {
  return Object.freeze({ declaration, notNull: constraint === "not null" });
}

/** A `TEXT` column of a declaration. Nullable unless `"not null"` is given. */
export function text<const D extends DeclarationId>(declaration: D): Column<string | null, D>;
export function text<const D extends DeclarationId>(
  declaration: D,
  constraint: "not null",
): Column<string, D>;
export function text(declaration: string, constraint?: "not null"): Column<string | null, string> {
  return column(declaration, constraint);
}

/** An `INTEGER` column of a declaration. Nullable unless `"not null"` is given. */
export function integer<const D extends DeclarationId>(declaration: D): Column<number | null, D>;
export function integer<const D extends DeclarationId>(
  declaration: D,
  constraint: "not null",
): Column<number, D>;
export function integer(
  declaration: string,
  constraint?: "not null",
): Column<number | null, string> {
  return column(declaration, constraint);
}

/** A `REAL` column of a declaration. Nullable unless `"not null"` is given. */
export function real<const D extends DeclarationId>(declaration: D): Column<number | null, D>;
export function real<const D extends DeclarationId>(
  declaration: D,
  constraint: "not null",
): Column<number, D>;
export function real(declaration: string, constraint?: "not null"): Column<number | null, string> {
  return column(declaration, constraint);
}

/** The columns of a table, by name. */
export type Columns = Readonly<Record<string, Column<unknown, string>>>;

/** How a table says how old a declaration's data in a row is, for the retention sweep. */
export interface RowAge {
  /** The column that holds when the data was written. It need not be a labelled column. */
  column: string;
  /** `ms` and `s`: epoch time as a number. `iso`: an ISO 8601 UTC timestamp ending in `Z`. */
  unit: "ms" | "s" | "iso";
}

type TypeOf<C extends Columns, K extends keyof C> =
  C[K] extends Column<infer T, string> ? T : never;
type DeclarationOf<C extends Columns, K extends keyof C> =
  C[K] extends Column<unknown, infer D> ? D : never;

/** The definition of a table. */
export interface TableDefinition<C extends Columns> {
  /** The column that holds the subject's opaque ID, and which kind of subject that is. */
  subject: { column: keyof C & string; kind: SubjectKind };
  /**
   * How old the data of each declaration in a row is. Needed for every declaration of a column
   * that has a retention. The data of one declaration may be younger than the row.
   */
  age?: { readonly [D in DeclarationOf<C, keyof C>]?: RowAge };
  columns: C;
}

/** A row read from a table: the selected columns. */
export type RowOf<C extends Columns, K extends keyof C> = { [P in K]: TypeOf<C, P> };

/** Conditions of a read or write: the named columns equal the given values. */
export type Where<C extends Columns> = {
  readonly [K in keyof C]?: NonNullable<TypeOf<C, K>> | Labelled<NonNullable<TypeOf<C, K>>, string>;
};

/**
 * Values to write, by column. A labelled value fits a column when every one of its labels is the
 * column's declaration or one that declaration depends on.
 */
export type Values<C extends Columns> = {
  readonly [K in keyof C]?:
    | TypeOf<C, K>
    | Labelled<TypeOf<C, K>, Reach<DeclarationOf<C, K>>>
    | Refused;
};

/** Options of a read. */
export interface ReadOptions<C extends Columns> {
  limit?: number;
  orderBy?: keyof C & string;
  descending?: boolean;
}

/** A D1 table of labelled data. Made with {@link table}. */
export class Table<C extends Columns> extends Store {
  readonly id: string;
  readonly binding: string;
  readonly name: string;
  readonly definition: TableDefinition<C>;
  readonly declarations: readonly string[];

  constructor(binding: string, name: string, definition: TableDefinition<C>) {
    super();
    requireIdentifier(binding, "A binding name");
    requireIdentifier(name, "A table name");
    for (const columnName of Object.keys(definition.columns)) {
      requireIdentifier(columnName, "A column name");
    }
    for (const age of Object.values<RowAge | undefined>(definition.age ?? {})) {
      if (age) requireIdentifier(age.column, "An age column");
    }
    if (!Object.hasOwn(definition.columns, definition.subject.column)) {
      throw new ConfigurationError(`Table ${name}: the subject column is not among the columns`);
    }
    this.id = `d1:${binding}.${name}`;
    this.binding = binding;
    this.name = name;
    this.definition = definition;
    this.declarations = [
      ...new Set(Object.values(definition.columns).map((entry) => entry.declaration)),
    ].toSorted();
  }

  override check(declarations: ReadonlyMap<string, BuildDeclaration>): void {
    const { columns, subject } = this.definition;
    const owner = columns[subject.column]?.declaration;
    for (const [name, entry] of Object.entries(columns)) {
      // Data of a declaration other than the subject column's is removed by setting it to NULL.
      if (entry.notNull && entry.declaration !== owner) {
        throw new ConfigurationError(
          `Table ${this.name}: column ${name} is "not null" but belongs to another declaration than the subject column, so it could not be erased on its own`,
        );
      }
      if (
        declarations.get(entry.declaration)?.retention !== undefined &&
        !this.#ageOf(entry.declaration)
      ) {
        throw new ConfigurationError(
          `Table ${this.name}: declaration ${entry.declaration} has a retention, so the table needs an age column for it`,
        );
      }
    }
  }

  #ageOf(declaration: string): RowAge | undefined {
    const ages = (this.definition.age ?? {}) as Readonly<Record<string, RowAge | undefined>>;
    return Object.hasOwn(ages, declaration) ? ages[declaration] : undefined;
  }

  #db(inst: Instance): D1Database {
    return bindingOf<D1Database>(inst, this);
  }

  #where(where: Where<C> | undefined): { sql: string; values: unknown[] } {
    const entries = Object.entries(where ?? {}).filter(([, value]) => value !== undefined);
    for (const [name] of entries) this.#known(name);
    return {
      sql:
        entries.length === 0
          ? ""
          : ` WHERE ${entries.map(([name]) => `${name} = ?`).join(" AND ")}`,
      // A labelled value may name the rows to look for; it does not leave the database call.
      values: entries.map(([, value]) => (isLabelled(value) ? reveal(value) : value)),
    };
  }

  #known(name: string): Column<unknown, string> {
    const entry = Object.hasOwn(this.definition.columns, name)
      ? this.definition.columns[name]
      : undefined;
    if (!entry) throw new ConfigurationError(`Table ${this.name} has no column of that name`);
    return entry;
  }

  /**
   * Reads rows: the named columns of the rows that match. Each row is labelled with the
   * declarations of the columns read.
   */
  async select<const K extends keyof C & string>(
    columns: readonly K[],
    where?: Where<C>,
    options: ReadOptions<C> = {},
  ): Promise<Labelled<RowOf<C, K>, DeclarationOf<C, K>>[]> {
    const { inst } = currentScope();
    requireRegistered(inst, this);
    if (columns.length === 0) throw new ConfigurationError("A read names at least one column");
    const labels = [...new Set(columns.map((name) => this.#known(name).declaration))];
    const condition = this.#where(where);
    let sql = `SELECT ${columns.join(", ")} FROM ${this.name}${condition.sql}`;
    if (options.orderBy !== undefined) {
      this.#known(options.orderBy);
      sql += ` ORDER BY ${options.orderBy}${options.descending ? " DESC" : ""}`;
    }
    if (options.limit !== undefined) sql += ` LIMIT ${Math.max(0, Math.floor(options.limit))}`;
    const { results } = await this.#db(inst)
      .prepare(sql)
      .bind(...condition.values)
      .all<RowOf<C, K>>();
    return results.map((row) => seal(row, labels) as Labelled<RowOf<C, K>, DeclarationOf<C, K>>);
  }

  /** Reads the first matching row, or `null`. */
  async first<const K extends keyof C & string>(
    columns: readonly K[],
    where?: Where<C>,
    options: ReadOptions<C> = {},
  ): Promise<Labelled<RowOf<C, K>, DeclarationOf<C, K>> | null> {
    const rows = await this.select(columns, where, { ...options, limit: 1 });
    return rows[0] ?? null;
  }

  async #write(
    values: Values<C>,
    statement: (names: string[]) => string,
    extra: unknown[] = [],
    where?: Where<C>,
  ): Promise<Written | Refused> {
    const scope = currentScope();
    requireRegistered(scope.inst, this);
    const entries = Object.entries(values).filter(([, value]) => value !== undefined);
    if (entries.length === 0) throw new ConfigurationError("A write names at least one column");
    const admitted = await admit(
      scope,
      entries.map(([name, value]) => ({ declaration: this.#known(name).declaration, value })),
    );
    if (!Array.isArray(admitted)) return admitted;
    // The row's subject column names the owner and is the row key; it is among the values of an
    // insert or in the condition of an update.
    const subjectColumn = this.definition.subject.column;
    const at = entries.findIndex(([name]) => name === subjectColumn);
    const named = where?.[subjectColumn];
    const key = at === -1 ? (isLabelled(named) ? reveal(named) : named) : admitted[at];
    const owner = ownerOf(scope.inst, this.definition.subject.kind, key);
    await hold(
      scope,
      this,
      entries.map(([name]) => this.#known(name).declaration),
      owner,
      owner === undefined ? NO_REF : refOf(key),
    );
    const result = await this.#db(scope.inst)
      .prepare(statement(entries.map(([name]) => name)))
      .bind(...admitted, ...extra)
      .run();
    return { changes: result.meta.changes };
  }

  /**
   * Inserts a row. If the current party is not entitled to a declaration of a column written,
   * nothing is written and the answer is a `Refused`. With `replace`, a row with the same key
   * is replaced.
   */
  insert(values: Values<C>, options: { replace?: boolean } = {}): Promise<Written | Refused> {
    return this.#write(
      values,
      (names) =>
        `INSERT${options.replace ? " OR REPLACE" : ""} INTO ${this.name} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    );
  }

  /** Updates the rows that match. Entitlement is checked as for {@link insert}. */
  update(where: Where<C>, values: Values<C>): Promise<Written | Refused> {
    const condition = this.#where(where);
    return this.#write(
      values,
      (names) =>
        `UPDATE ${this.name} SET ${names.map((name) => `${name} = ?`).join(", ")}${condition.sql}`,
      condition.values,
      where,
    );
  }

  /** Deletes the rows that match. */
  async delete(where: Where<C>): Promise<Written> {
    const { inst } = currentScope();
    requireRegistered(inst, this);
    const condition = this.#where(where);
    const result = await this.#db(inst)
      .prepare(`DELETE FROM ${this.name}${condition.sql}`)
      .bind(...condition.values)
      .run();
    // A deletion by the subject column takes the subject's rows: nothing of it is held here.
    const named = where[this.definition.subject.column];
    const owner = ownerOf(
      inst,
      this.definition.subject.kind,
      isLabelled(named) ? reveal(named) : named,
    );
    if (owner !== undefined && Object.keys(where).length === 1) {
      await dropHoldingsAt(inst, storeTarget(this.id), { subject: owner });
    }
    return { changes: result.meta.changes };
  }

  /** The columns of a declaration, and whether the subject column is one of them. */
  #columnsOf(declaration: string): { names: string[]; wholeRow: boolean } {
    const { columns, subject } = this.definition;
    const names = Object.entries(columns)
      .filter(([, entry]) => entry.declaration === declaration)
      .map(([name]) => name);
    return { names, wholeRow: names.includes(subject.column) };
  }

  /**
   * @internal Without a declaration: deletes the subject's rows. With one: deletes the rows if
   * the subject column belongs to the declaration (the row cannot exist without it), otherwise
   * sets the declaration's columns to `NULL`.
   */
  async erase(inst: Instance, subject: SubjectId, declaration?: string): Promise<void> {
    const key = subjectKey(inst, this.definition.subject.kind, subject);
    if (key === undefined) return;
    const subjectColumn = this.definition.subject.column;
    const db = this.#db(inst);
    const part = declaration === undefined ? undefined : this.#columnsOf(declaration);
    if (!part || part.wholeRow) {
      await db.prepare(`DELETE FROM ${this.name} WHERE ${subjectColumn} = ?`).bind(key).run();
    } else if (part.names.length > 0) {
      const sets = part.names.map((name) => `${name} = NULL`).join(", ");
      await db
        .prepare(`UPDATE ${this.name} SET ${sets} WHERE ${subjectColumn} = ?`)
        .bind(key)
        .run();
    }
  }

  /** @internal The subject's rows, labelled columns only. */
  async export(inst: Instance, subject: SubjectId): Promise<unknown> {
    const key = subjectKey(inst, this.definition.subject.kind, subject);
    if (key === undefined) return [];
    const names = Object.keys(this.definition.columns).join(", ");
    const { results } = await this.#db(inst)
      .prepare(`SELECT ${names} FROM ${this.name} WHERE ${this.definition.subject.column} = ?`)
      .bind(key)
      .all();
    return results;
  }

  /** @internal Removes a declaration's data that was written before `cutoff`. */
  async sweep(inst: Instance, declaration: string, cutoff: number): Promise<void> {
    const age = this.#ageOf(declaration);
    const part = this.#columnsOf(declaration);
    if (!age || part.names.length === 0) return;
    const limit =
      age.unit === "ms"
        ? cutoff
        : age.unit === "s"
          ? Math.floor(cutoff / 1000)
          : new Date(cutoff).toISOString();
    const db = this.#db(inst);
    if (part.wholeRow) {
      await db.prepare(`DELETE FROM ${this.name} WHERE ${age.column} < ?`).bind(limit).run();
      return;
    }
    const sets = part.names.map((name) => `${name} = NULL`).join(", ");
    const present = part.names.map((name) => `${name} IS NOT NULL`).join(" OR ");
    await db
      .prepare(`UPDATE ${this.name} SET ${sets} WHERE ${age.column} < ? AND (${present})`)
      .bind(limit)
      .run();
  }
}

/**
 * Declares a D1 table of labelled data.
 *
 * ```ts
 * export const users = table("DB", "users", {
 *   subject: { column: "id", kind: "person" },
 *   age: { account: { column: "created_at", unit: "ms" }, newsletter: { column: "digest_since", unit: "ms" } },
 *   columns: {
 *     id: text("account", "not null"),
 *     email: text("account"),
 *     digest_day: text("newsletter"),
 *   },
 * });
 * ```
 *
 * `binding` is the name of the D1 binding in the Worker's `env`. List the table in the `stores`
 * option.
 */
export function table<const C extends Columns>(
  binding: string,
  name: string,
  definition: TableDefinition<C>,
): Table<C> {
  return new Table(binding, name, definition);
}
