import mysql from 'mysql2';
import {
  convertDriverError,
  DriverAdapterError,
  IsolationLevel,
  mapArg,
  mapColumnType,
  mapRow,
  Mysql2Field,
  SqlDriverAdapter,
  SqlDriverAdapterFactory,
  SqlIsolationLevel,
  SqlQuery,
  SqlResultSet,
  SqlTransaction,
  typeCast,
} from './lib';

export { IsolationLevel } from './lib';

type Mysql2Entry = {
  startTransaction(opts?: {
    isolationLevel?: IsolationLevel;
    onQuery?: (input: string | mysql.QueryOptions) => void;
  }): Promise<{ rollback(): Promise<void> }>;
  unPatch(): Promise<void>;
  setDebug(debugMode: boolean): void;
  MySQLTransactionTestError: new (message: string) => Error;
  ParallelTransactionConflictError: new (savepointId: number, otherSavepointId: number | null) => Error;
};

// Loads the mysql2 entry for its driver patch (all queries join the per-test transaction) and shared API.
// Extension-less require resolves to ../mysql2/index.ts under ts-jest and to ../mysql2/index.js in the published package.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mysql2Entry: Mysql2Entry = require('../mysql2/index');

export const startTransaction = mysql2Entry.startTransaction;
export const unPatch = mysql2Entry.unPatch;
export const setDebug = mysql2Entry.setDebug;
export const MySQLTransactionTestError = mysql2Entry.MySQLTransactionTestError;
export const ParallelTransactionConflictError = mysql2Entry.ParallelTransactionConflictError;

export const ADAPTER_NAME = 'mysql-transactional-tests/prisma';

const LIBRARY_ISOLATION_LEVELS: IsolationLevel[] = [
  'READ UNCOMMITTED',
  'READ COMMITTED',
  'REPEATABLE READ',
  'SERIALIZABLE',
];
const SAFE_SAVEPOINT = /^[A-Za-z0-9_]+$/;

type Runner = (opts: mysql.QueryOptions) => Promise<{ rows: any; fields?: Mysql2Field[] }>;

function runQuery(conn: mysql.Connection | mysql.Pool | mysql.PoolConnection, opts: mysql.QueryOptions) {
  return new Promise<{ rows: any; fields?: Mysql2Field[] }>((resolve, reject) => {
    (conn.query as any)(opts, (err: mysql.QueryError | null, rows: any, fields?: Mysql2Field[]) =>
      err ? reject(err) : resolve({ rows, fields }),
    );
  });
}

async function perform(run: Runner, query: SqlQuery, mode: 'queryRaw'): Promise<SqlResultSet>;
async function perform(run: Runner, query: SqlQuery, mode: 'executeRaw'): Promise<number>;
async function perform(run: Runner, query: SqlQuery, mode: 'queryRaw' | 'executeRaw'): Promise<SqlResultSet | number> {
  try {
    const values = query.args.map((arg, i) => mapArg(arg, query.argTypes[i]));
    const { rows, fields } = await run({
      sql: query.sql,
      values: values as any,
      rowsAsArray: true,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      typeCast: typeCast as any,
    });
    const affectedRows = rows?.affectedRows ?? 0;
    const lastInsertId = rows?.insertId?.toString();
    if (mode === 'executeRaw') {
      return affectedRows;
    }
    if (!fields || !Array.isArray(rows)) {
      return { columnNames: [], columnTypes: [], rows: [], lastInsertId };
    }
    return {
      columnNames: fields.map((field) => field.name),
      columnTypes: fields.map(mapColumnType),
      rows: (rows as unknown[][]).map((row) => mapRow(row, fields)),
      lastInsertId,
    };
  } catch (error) {
    throw new DriverAdapterError(convertDriverError(error));
  }
}

async function runControl(conn: mysql.PoolConnection, sql: string) {
  try {
    await runQuery(conn, { sql });
  } catch (error) {
    throw new DriverAdapterError(convertDriverError(error));
  }
}

function promisifyCallback<T = void>(fn: (cb: (err: mysql.QueryError | null, result?: T) => void) => void) {
  return new Promise<T>((resolve, reject) => {
    fn((err, result) => (err ? reject(err) : resolve(result as T)));
  });
}

class PrismaMysql2Transaction implements SqlTransaction {
  readonly provider = 'mysql' as const;
  readonly adapterName = ADAPTER_NAME;
  readonly options = { usePhantomQuery: true as const };
  private finished = false;
  private touched = false;

  constructor(private readonly conn: mysql.PoolConnection) {}

  queryRaw(query: SqlQuery): Promise<SqlResultSet> {
    this.touched = true;
    return perform((opts) => runQuery(this.conn, opts), query, 'queryRaw');
  }

  executeRaw(query: SqlQuery): Promise<number> {
    this.touched = true;
    return perform((opts) => runQuery(this.conn, opts), query, 'executeRaw');
  }

  async commit() {
    if (this.finished) {
      return;
    }
    this.finished = true;
    // nothing ran inside the transaction: the savepoint was never created, so there is nothing to release
    if (!this.touched) {
      return;
    }
    await promisifyCallback((cb) => this.conn.commit(cb));
  }

  async rollback() {
    if (this.finished) {
      return;
    }
    this.finished = true;
    if (!this.touched) {
      return;
    }
    await promisifyCallback((cb) => this.conn.rollback(cb));
  }

  async createSavepoint(name: string) {
    this.touched = true;
    await runControl(this.conn, `SAVEPOINT ${safeSavepoint(name)}`);
  }

  async rollbackToSavepoint(name: string) {
    this.touched = true;
    await runControl(this.conn, `ROLLBACK TO SAVEPOINT ${safeSavepoint(name)}`);
  }

  async releaseSavepoint(name: string) {
    this.touched = true;
    await runControl(this.conn, `RELEASE SAVEPOINT ${safeSavepoint(name)}`);
  }
}

function safeSavepoint(name: string) {
  if (!SAFE_SAVEPOINT.test(name)) {
    throw new Error(`Invalid savepoint name: ${name}`);
  }
  return name;
}

class PrismaMysql2Adapter implements SqlDriverAdapter {
  readonly provider = 'mysql' as const;
  readonly adapterName = ADAPTER_NAME;

  constructor(
    private readonly pool: mysql.Pool,
    private readonly config: mysql.PoolOptions,
  ) {}

  queryRaw(query: SqlQuery): Promise<SqlResultSet> {
    return perform((opts) => runQuery(this.pool, opts), query, 'queryRaw');
  }

  executeRaw(query: SqlQuery): Promise<number> {
    return perform((opts) => runQuery(this.pool, opts), query, 'executeRaw');
  }

  executeScript(): Promise<void> {
    throw new Error('executeScript is not supported by mysql-transactional-tests/prisma');
  }

  async startTransaction(isolationLevel?: SqlIsolationLevel): Promise<SqlTransaction> {
    // per-transaction isolation cannot be changed once the shared test transaction is open;
    // set it on the library-level startTransaction({ isolationLevel }) instead
    if (isolationLevel && !LIBRARY_ISOLATION_LEVELS.includes(isolationLevel as IsolationLevel)) {
      throw new DriverAdapterError({ kind: 'InvalidIsolationLevel', level: isolationLevel });
    }
    let conn: mysql.PoolConnection | undefined;
    try {
      conn = await promisifyCallback<mysql.PoolConnection>((cb) => this.pool.getConnection(cb as any));
    } catch (error) {
      throw new DriverAdapterError(convertDriverError(error));
    }
    try {
      // dedicated connection per transaction: patched beginTransaction maps to SAVEPOINT
      await promisifyCallback((cb) => conn!.beginTransaction(cb));
    } catch (error) {
      conn!.release();
      throw new DriverAdapterError(convertDriverError(error));
    }
    return new PrismaMysql2Transaction(conn!);
  }

  getConnectionInfo() {
    // shortcut: assumes MySQL >= 8.0.13 (relation joins), probe SELECT VERSION() if older servers matter
    return { schemaName: this.config.database, supportsRelationJoins: true };
  }

  dispose(): Promise<void> {
    // the shared test transaction holds a pooled connection with release disabled;
    // the pool is intentionally kept for the lifetime of the test process
    return Promise.resolve();
  }
}

export function createPrismaAdapterFactory(config: mysql.PoolOptions): SqlDriverAdapterFactory {
  let pool: mysql.Pool | undefined;
  return {
    provider: 'mysql',
    adapterName: ADAPTER_NAME,
    async connect(): Promise<SqlDriverAdapter> {
      pool = pool || mysql.createPool(config);
      return new PrismaMysql2Adapter(pool, config);
    },
  };
}
