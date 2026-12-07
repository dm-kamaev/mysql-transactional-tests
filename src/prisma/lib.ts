export type IsolationLevel = 'REPEATABLE READ' | 'SERIALIZABLE' | 'READ COMMITTED' | 'READ UNCOMMITTED';

export type SqlIsolationLevel = 'READ UNCOMMITTED' | 'READ COMMITTED' | 'REPEATABLE READ' | 'SNAPSHOT' | 'SERIALIZABLE';

// Mirrors of @prisma/driver-adapter-utils contract types (structural compatibility, zero runtime dependency)
export type ArgScalarType =
  | 'string'
  | 'int'
  | 'bigint'
  | 'float'
  | 'decimal'
  | 'boolean'
  | 'enum'
  | 'uuid'
  | 'json'
  | 'datetime'
  | 'bytes'
  | 'unknown';
export type Arity = 'scalar' | 'list';
export type ArgType = {
  scalarType: ArgScalarType;
  dbType?: string;
  arity: Arity;
};

export const ColumnTypeEnum = {
  Int32: 0,
  Int64: 1,
  Float: 2,
  Double: 3,
  Numeric: 4,
  Boolean: 5,
  Character: 6,
  Text: 7,
  Date: 8,
  Time: 9,
  DateTime: 10,
  Json: 11,
  Enum: 12,
  Bytes: 13,
  Set: 14,
  Uuid: 15,
  Int32Array: 64,
  Int64Array: 65,
  FloatArray: 66,
  DoubleArray: 67,
  NumericArray: 68,
  BooleanArray: 69,
  CharacterArray: 70,
  TextArray: 71,
  DateArray: 72,
  TimeArray: 73,
  DateTimeArray: 74,
  JsonArray: 75,
  EnumArray: 76,
  BytesArray: 77,
  UuidArray: 78,
  UnknownNumber: 128,
} as const;

export type ColumnType = (typeof ColumnTypeEnum)[keyof typeof ColumnTypeEnum];

export type SqlQuery = {
  sql: string;
  args: Array<unknown>;
  argTypes: Array<ArgType>;
};

export type SqlResultSet = {
  columnTypes: Array<ColumnType>;
  columnNames: Array<string>;
  rows: Array<Array<unknown>>;
  lastInsertId?: string;
};

export type TransactionOptions = {
  usePhantomQuery: boolean;
};

export type ConnectionInfo = {
  schemaName?: string;
  maxBindValues?: number;
  supportsRelationJoins: boolean;
};

export interface SqlQueryable {
  queryRaw(query: SqlQuery): Promise<SqlResultSet>;
  executeRaw(query: SqlQuery): Promise<number>;
}

export interface SqlTransaction extends SqlQueryable {
  readonly provider: 'mysql';
  readonly adapterName: string;
  readonly options: TransactionOptions;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  createSavepoint?(name: string): Promise<void>;
  rollbackToSavepoint?(name: string): Promise<void>;
  releaseSavepoint?(name: string): Promise<void>;
}

export interface SqlDriverAdapter extends SqlQueryable {
  readonly provider: 'mysql';
  readonly adapterName: string;
  executeScript(script: string): Promise<void>;
  startTransaction(isolationLevel?: SqlIsolationLevel): Promise<SqlTransaction>;
  getConnectionInfo?(): ConnectionInfo;
  dispose(): Promise<void>;
}

export interface SqlDriverAdapterFactory {
  readonly provider: 'mysql';
  readonly adapterName: string;
  connect(): Promise<SqlDriverAdapter>;
}

export type MappedError =
  | { kind: 'UnsupportedNativeDataType'; type: string }
  | { kind: 'InvalidIsolationLevel'; level: string }
  | { kind: 'LengthMismatch'; column?: string }
  | {
      kind: 'UniqueConstraintViolation';
      constraint?: { fields: string[] } | { index: string } | { foreignKey: object };
      table?: string;
    }
  | {
      kind: 'NullConstraintViolation';
      constraint?: { fields: string[] } | { index: string } | { foreignKey: object };
    }
  | {
      kind: 'ForeignKeyConstraintViolation';
      constraint?: { fields: string[] } | { index: string } | { foreignKey: object };
    }
  | { kind: 'ValueOutOfRange'; cause?: string }
  | { kind: 'TableDoesNotExist'; table?: string }
  | { kind: 'ColumnNotFound'; column?: string }
  | { kind: 'DatabaseDoesNotExist'; db?: string }
  | { kind: 'DatabaseAlreadyExists'; db?: string }
  | { kind: 'DatabaseAccessDenied'; db?: string }
  | { kind: 'AuthenticationFailed'; user?: string }
  | { kind: 'MissingFullTextSearchIndex' }
  | { kind: 'TransactionWriteConflict' }
  | { kind: 'TooManyConnections'; cause?: string }
  | { kind: 'mysql'; code: number; message: string; state: string; cause?: string };

// Duck-typed copy of @prisma/driver-adapter-utils DriverAdapterError: Prisma recognizes it by name + cause
export class DriverAdapterError extends Error {
  name = 'DriverAdapterError';
  cause: MappedError;

  constructor(payload: MappedError) {
    super(payload.kind);
    this.cause = payload;
  }
}

export type Mysql2Field = {
  name: string;
  type: number;
  flags: number;
  characterSet: number;
};

const UNSIGNED_FLAG = 32;
const ENUM_FLAG = 256;
const BINARY_COLLATION_INDEX = 63;

export function mapColumnType(field: Mysql2Field): ColumnType {
  switch (field.type) {
    case 1: // TINY
    case 2: // SHORT
    case 9: // INT24
    case 13: // YEAR
      return ColumnTypeEnum.Int32;
    case 3: // LONG
      return field.flags & UNSIGNED_FLAG ? ColumnTypeEnum.Int64 : ColumnTypeEnum.Int32;
    case 8: // LONGLONG
      return ColumnTypeEnum.Int64;
    case 4: // FLOAT
      return ColumnTypeEnum.Float;
    case 5: // DOUBLE
      return ColumnTypeEnum.Double;
    case 7: // TIMESTAMP
    case 12: // DATETIME
      return ColumnTypeEnum.DateTime;
    case 10: // DATE
    case 14: // NEWDATE
      return ColumnTypeEnum.Date;
    case 11: // TIME
      return ColumnTypeEnum.Time;
    case 0: // DECIMAL
    case 246: // NEWDECIMAL
      return ColumnTypeEnum.Numeric;
    case 245: // JSON
      return ColumnTypeEnum.Json;
    case 249: // TINY_BLOB
    case 250: // MEDIUM_BLOB
    case 251: // LONG_BLOB
    case 252: // BLOB
    case 253: // VAR_STRING
    case 254: // STRING (CHAR/ENUM/SET live here too, by flags)
      if (field.flags & ENUM_FLAG) {
        return ColumnTypeEnum.Enum;
      }
      return field.characterSet === BINARY_COLLATION_INDEX ? ColumnTypeEnum.Bytes : ColumnTypeEnum.Text;
    case 16: // BIT
    case 255: // GEOMETRY
      return ColumnTypeEnum.Bytes;
    case 248: // SET
      return ColumnTypeEnum.Set;
    case 6: // NULL
      return ColumnTypeEnum.Int32;
    default:
      throw new DriverAdapterError({ kind: 'UnsupportedNativeDataType', type: String(field.type) });
  }
}

export function mapArg(arg: unknown, argType: ArgType): unknown {
  if (arg === null) {
    return null;
  }
  if (typeof arg === 'boolean') {
    return arg ? 1 : 0;
  }
  if (typeof arg === 'string' && argType.scalarType === 'bigint') {
    return BigInt(arg);
  }
  if (typeof arg === 'string' && argType.scalarType === 'datetime') {
    arg = new Date(arg);
  }
  if (arg instanceof Date) {
    // dbType may carry a precision suffix, e.g. 'DATETIME(0)' / 'TIME(0)'
    const dbType = argType.dbType ?? '';
    if (dbType.startsWith('TIME')) {
      return formatTime(arg);
    }
    if (dbType.startsWith('DATETIME') || dbType.startsWith('TIMESTAMP')) {
      return formatDateTime(arg);
    }
    if (dbType.startsWith('DATE')) {
      return formatDate(arg);
    }
    return formatDateTime(arg);
  }
  if (typeof arg === 'string' && argType.scalarType === 'bytes') {
    return Buffer.from(arg, 'base64');
  }
  if (ArrayBuffer.isView(arg)) {
    return Buffer.from(arg.buffer, arg.byteOffset, arg.byteLength);
  }
  return arg;
}

export function mapRow(row: Array<unknown>, fields: Mysql2Field[]): Array<unknown> {
  return row.map((value, i) => {
    const type = fields?.[i]?.type;
    if (value === null) {
      return null;
    }
    if (type === 7 || type === 12) {
      // dateStrings yields naive datetime strings, Prisma expects ISO 8601 with UTC offset
      return new Date(`${value}Z`).toISOString().replace(/(\.000)?Z$/, '+00:00');
    }
    if (type === 245 && typeof value === 'object') {
      // mysql2 pre-parses JSON despite typeCast, Prisma expects raw JSON text
      return JSON.stringify(value);
    }
    if (typeof value === 'bigint') {
      return value.toString();
    }
    return value;
  });
}

function pad(n: number, z = 2) {
  return String(n).padStart(z, '0');
}

function formatDateTime(date: Date) {
  const ms = date.getUTCMilliseconds();
  return (
    pad(date.getUTCFullYear(), 4) +
    '-' +
    pad(date.getUTCMonth() + 1) +
    '-' +
    pad(date.getUTCDate()) +
    ' ' +
    pad(date.getUTCHours()) +
    ':' +
    pad(date.getUTCMinutes()) +
    ':' +
    pad(date.getUTCSeconds()) +
    (ms ? '.' + String(ms).padStart(3, '0') : '')
  );
}

function formatDate(date: Date) {
  return pad(date.getUTCFullYear(), 4) + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate());
}

function formatTime(date: Date) {
  const ms = date.getUTCMilliseconds();
  return (
    pad(date.getUTCHours()) +
    ':' +
    pad(date.getUTCMinutes()) +
    ':' +
    pad(date.getUTCSeconds()) +
    (ms ? '.' + String(ms).padStart(3, '0') : '')
  );
}

export const typeCast = (field: { type: number; string(): string; buffer(): Buffer }, next: () => unknown) => {
  if (field.type === 245) {
    // keep JSON as raw text, Prisma parses it
    return field.string();
  }
  if (field.type === 255) {
    return field.buffer();
  }
  return next();
};

type Mysql2Error = {
  errno?: number;
  sqlMessage?: string | null;
  sqlState?: string | null;
  cause?: { message?: string };
};

export function isMysql2Error(error: unknown): error is Mysql2Error {
  const e = error as Mysql2Error;
  return (
    typeof e?.errno === 'number' &&
    (typeof e.sqlMessage === 'string' || e.sqlMessage === null) &&
    (typeof e.sqlState === 'string' || e.sqlState === null)
  );
}

export function convertDriverError(error: unknown): MappedError & { originalCode?: string; originalMessage?: string } {
  if (!isMysql2Error(error)) {
    throw error;
  }
  return {
    originalCode: error.errno!.toString(),
    originalMessage: error.sqlMessage ?? 'N/A',
    ...mapDriverError(error),
  };
}

function mapDriverError(error: Mysql2Error): MappedError {
  const quoted = quotedParts(error.sqlMessage);
  switch (error.errno) {
    case 1062: {
      const keyParts = quoted.at(-1)?.split('.');
      const table = keyParts && keyParts.length > 1 ? keyParts.slice(0, -1).join('.') : undefined;
      const index = keyParts?.at(-1);
      return {
        kind: 'UniqueConstraintViolation',
        constraint: index !== undefined ? { index } : undefined,
        table,
      };
    }
    case 1451:
    case 1452: {
      const field = error.sqlMessage?.split(' ').at(17)?.split('`').at(1);
      return {
        kind: 'ForeignKeyConstraintViolation',
        constraint: field !== undefined ? { fields: [field] } : undefined,
      };
    }
    case 1263: {
      const index = quoted.at(-1);
      return {
        kind: 'NullConstraintViolation',
        constraint: index !== undefined ? { index } : undefined,
      };
    }
    case 1264:
      return {
        kind: 'ValueOutOfRange',
        cause: error.sqlMessage ?? 'N/A',
      };
    case 1364:
    case 1048: {
      const field = quoted.at(0);
      return {
        kind: 'NullConstraintViolation',
        constraint: field !== undefined ? { fields: [field] } : undefined,
      };
    }
    case 1049:
      return { kind: 'DatabaseDoesNotExist', db: quoted.at(-1) };
    case 1007:
      return { kind: 'DatabaseAlreadyExists', db: quoted.at(0) };
    case 1044:
      return { kind: 'DatabaseAccessDenied', db: quoted.at(-1) };
    case 1045:
      return { kind: 'AuthenticationFailed', user: quoted.at(0) };
    case 1146:
      return { kind: 'TableDoesNotExist', table: quoted.at(0)?.split('.').pop() };
    case 1054:
      return { kind: 'ColumnNotFound', column: quoted.at(0) };
    case 1406:
      return { kind: 'LengthMismatch', column: quoted.at(0) };
    case 1191:
      return { kind: 'MissingFullTextSearchIndex' };
    case 1213:
      return { kind: 'TransactionWriteConflict' };
    case 1040:
    case 1203:
      return {
        kind: 'TooManyConnections',
        cause: error.sqlMessage ?? 'N/A',
      };
    default:
      return {
        kind: 'mysql',
        code: error.errno!,
        message: error.sqlMessage ?? 'N/A',
        state: error.sqlState ?? 'N/A',
        cause: error.cause?.message ?? undefined,
      };
  }
}

function quotedParts(message: string | null | undefined): Array<string | undefined> {
  return (message?.match(/'[^']*'/g) ?? []).map((part) => part.slice(1, -1));
}
