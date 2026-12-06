import type sql from 'mssql';

export interface Column {
  name: string;
  /** As written in DDL: int, nvarchar(50), decimal(10,2), varchar(max), datetime2(7)… */
  type: string;
  nullable: boolean;
  identity: boolean;
}

export interface ForeignKey {
  columns: string[];
  refTable: string;
  refColumns: string[];
}

export interface Table {
  name: string;
  columns: Column[];
  pk?: string[];
  fks: ForeignKey[];
  /** Definitions as SQL Server stores them, e.g. ([price]>(0)). */
  checks: string[];
  /** Columns of each UNIQUE constraint or unique index. */
  uniques: string[][];
  defaults: { column: string; definition: string }[];
}

export interface Catalog {
  tables: Table[];
}

// One batch, one result set per part. Constraints come in creation order (object_id), keys in key order.
const CATALOG_SQL = `
SELECT t.object_id AS id, t.name FROM sys.tables t WHERE t.is_ms_shipped = 0 ORDER BY t.name;

SELECT c.object_id AS id, c.name, ty.name AS type, ty.is_user_defined AS userType, c.max_length AS maxLength,
       c.precision, c.scale, c.is_nullable AS nullable, c.is_identity AS [identity]
FROM sys.columns c
JOIN sys.tables t ON t.object_id = c.object_id
JOIN sys.types ty ON ty.user_type_id = c.user_type_id
ORDER BY c.object_id, c.column_id;

SELECT i.object_id AS id, i.index_id AS keyId, i.is_primary_key AS pk, col.name AS [column]
FROM sys.indexes i
JOIN sys.tables t ON t.object_id = i.object_id
JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id
WHERE i.is_primary_key = 1 OR i.is_unique = 1
ORDER BY i.object_id, i.index_id, ic.key_ordinal;

SELECT fk.parent_object_id AS id, fk.object_id AS keyId, rt.name AS refTable, pc.name AS [column], rc.name AS refColumn
FROM sys.foreign_keys fk
JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
ORDER BY fk.parent_object_id, fk.object_id, fkc.constraint_column_id;

SELECT parent_object_id AS id, definition FROM sys.check_constraints ORDER BY parent_object_id, object_id;

SELECT dc.parent_object_id AS id, col.name AS [column], dc.definition
FROM sys.default_constraints dc
JOIN sys.columns col ON col.object_id = dc.parent_object_id AND col.column_id = dc.parent_column_id
ORDER BY dc.parent_object_id, col.column_id;`;

interface TableRow {
  id: number;
  name: string;
}
interface ColumnRow {
  id: number;
  name: string;
  type: string;
  userType: boolean;
  maxLength: number;
  precision: number;
  scale: number;
  nullable: boolean;
  identity: boolean;
}
interface KeyRow {
  id: number;
  keyId: number;
  pk: boolean;
  column: string;
}
interface ForeignKeyRow {
  id: number;
  keyId: number;
  refTable: string;
  column: string;
  refColumn: string;
}
interface CheckRow {
  id: number;
  definition: string;
}
interface DefaultRow {
  id: number;
  column: string;
  definition: string;
}

/** Reads the user tables of the pool's database (sys.tables, sys.columns, sys.types, sys.indexes / sys.index_columns,
 *  sys.foreign_keys / sys.foreign_key_columns, sys.check_constraints, sys.default_constraints). */
export async function readCatalog(pool: sql.ConnectionPool): Promise<Catalog> {
  const result = await pool.request().batch(CATALOG_SQL);
  const [tables, columns, keys, fks, checks, defaults] = result.recordsets as unknown as [
    TableRow[],
    ColumnRow[],
    KeyRow[],
    ForeignKeyRow[],
    CheckRow[],
    DefaultRow[],
  ];
  return {
    tables: tables.map(({ id, name }): Table => {
      const own = <T extends { id: number }>(rows: T[]) => rows.filter((row) => row.id === id);
      const indexes = byKey(own(keys));
      const pk = indexes.find((rows) => rows[0].pk)?.map((k) => k.column);
      return {
        name,
        columns: own(columns).map((c) => ({ name: c.name, type: typeName(c), nullable: c.nullable, identity: c.identity })),
        ...(pk && { pk }),
        fks: byKey(own(fks)).map((rows) => ({ columns: rows.map((f) => f.column), refTable: rows[0].refTable, refColumns: rows.map((f) => f.refColumn) })),
        checks: own(checks).map((c) => c.definition),
        uniques: indexes.filter((rows) => !rows[0].pk).map((rows) => rows.map((k) => k.column)),
        defaults: own(defaults).map((d) => ({ column: d.column, definition: d.definition })),
      };
    }),
  };
}

/** The rows of each key (index or foreign key), keys and their columns in order. */
function byKey<T extends { keyId: number }>(rows: T[]): T[][] {
  const groups = new Map<number, T[]>();
  for (const row of rows) groups.set(row.keyId, [...(groups.get(row.keyId) ?? []), row]);
  return [...groups.values()];
}

function typeName(c: ColumnRow): string {
  if (c.userType) return c.type;
  const size = (n: number) => (c.maxLength === -1 ? 'max' : String(n));
  switch (c.type) {
    case 'varchar':
    case 'char':
    case 'varbinary':
    case 'binary':
      return `${c.type}(${size(c.maxLength)})`;
    case 'nvarchar':
    case 'nchar':
      return `${c.type}(${size(c.maxLength / 2)})`;
    case 'decimal':
    case 'numeric':
      return `${c.type}(${c.precision},${c.scale})`;
    case 'datetime2':
    case 'time':
    case 'datetimeoffset':
      return `${c.type}(${c.scale})`;
    default:
      return c.type;
  }
}
