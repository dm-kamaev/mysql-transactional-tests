import mysql from 'mysql2';
import { extractSqlQuery, getAllPropsOfObj, IsolationLevel } from './lib';

type QueryOptions =
  | [options?: mysql.QueryOptions | undefined, callback?: ((err: mysql.QueryError) => void) | undefined]
  | [options: string | mysql.QueryOptions, values: any, callback?: any]
  | [callback?: ((err: any) => void) | undefined];

type QueryOptionsPatched =
  | [options?: (mysql.QueryOptions & { __sql__: string }) | undefined, callback?: ((err: any) => void) | undefined]
  | [options: string | (mysql.QueryOptions & { __sql__: string }), values: any, callback?: any]
  | [callback?: ((err: any) => void) | undefined];

const options: { isolationLevel?: IsolationLevel; onQuery?: (input: string | mysql.QueryOptions) => void } = {};
let patchActivated = false;
const createPoolOrigin = mysql.createPool;
const createConnectionOrigin = mysql.createConnection;
let pool: mysql.Pool | undefined;
let getConnectionOrigin: mysql.Pool['getConnection'] | undefined;
let globalTrxConnection: mysql.PoolConnection | undefined;
let initPromise: Promise<void> | undefined;
let releaseOrigin: () => void | undefined;
let rollbackOrigin: mysql.Connection['rollback'] | undefined;
let queryTrx: mysql.Connection['query'] | undefined;

let counterSavepointId = 1;

type TrxRecord = { savepointSeq: number; lastSeq: number };
let querySeq = 0;
const openTrx = new Map<number, TrxRecord>();

function newTrxRecord(): TrxRecord {
  return { savepointSeq: -1, lastSeq: -1 };
}

function markSavepoint(record: TrxRecord, savepointId: number) {
  record.savepointSeq = record.lastSeq = querySeq;
  openTrx.set(savepointId, record);
}

function touchTrx(record: TrxRecord) {
  record.lastSeq = querySeq;
}

export class MySQLTransactionTestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MySQLTransactionTestError';
  }
}

export class ParallelTransactionConflictError extends MySQLTransactionTestError {
  constructor(savepointId: number, otherSavepointId: number) {
    super(
      `Cannot rollback transaction of SAVEPOINT sp_${savepointId}: query of another parallel transaction (SAVEPOINT sp_${otherSavepointId}) ` +
        'was executed after it and would be lost. Queries of parallel transactions must not interleave',
    );
    this.name = 'ParallelTransactionConflictError';
  }
}

function rollbackConflict(savepointId: number, record: TrxRecord): ParallelTransactionConflictError | undefined {
  if (record.savepointSeq < 0) {
    return undefined;
  }
  for (const [id, other] of openTrx) {
    if (id !== savepointId && other.lastSeq > record.savepointSeq) {
      return new ParallelTransactionConflictError(savepointId, id);
    }
  }
  return undefined;
}

let DEBUG = false;
const logger = (...input) => (DEBUG ? console.log.apply(console.log, input) : {});

mysql.createPool = function (config) {
  pool = createPoolOrigin(config);
  getConnectionOrigin = pool.getConnection.bind(pool);

  pool.getConnection = async function (cb) {
    if (!patchActivated) {
      return getConnectionOrigin!(cb);
    }

    if (!globalTrxConnection) {
      try {
        await ensureGlobalTrx();
      } catch (err) {
        return cb(err as mysql.QueryError, null as unknown as mysql.PoolConnection);
      }
    }

    const proxyConnection = {} as mysql.PoolConnection;
    // Rest operator can't copy properties from prototype of object
    const keys = getAllPropsOfObj(globalTrxConnection);
    keys.forEach((el) => {
      proxyConnection[el] = globalTrxConnection![el];
    });

    proxyConnection.query = function (...input) {
      const firstParam = input[0];
      const sql = extractSqlQuery(firstParam);
      const cb = input.at(-1);
      if (sql.startsWith('BEGIN') || sql.startsWith('START TRANSACTION')) {
        proxyConnection!.beginTransaction(cb);
        return this;
      } else if (/TRANSACTION\s+ISOLATION\s+LEVEL/.test(sql)) {
        if (typeof cb === 'function') {
          cb();
          return this;
        }
        return this;
      } else {
        options.onQuery!(input[0]);
        return queryTrx!.apply(globalTrxConnection, input as any);
      }
    };

    proxyConnection.beginTransaction = function (...input: [callback: (err: mysql.QueryError | null) => void]) {
      if (!globalTrxConnection) {
        throw new MySQLTransactionTestError('Not found transaction');
      }

      const savepointId = counterSavepointId++;
      const output = addCustomSql('savepoint', input, savepointId);
      // We will start transaction (call "savepoint") when first query was triggered
      // Briefly, we start transaction only at first query
      let isTrxBegun = false;
      const record = newTrxRecord();

      proxyConnection.query = function (...input) {
        // if transaction not begun then executed "begin" or "start transaction" and call neccessary sql query
        if (!isTrxBegun) {
          options.onQuery!(output[0] as mysql.QueryOptions);
          logger('[Fake transaction]: Query', output[0]);
          const sql =
            output[0] && typeof output[0] !== 'string' && typeof output[0] !== 'function' && output[0].__sql__;
          const run = queryTrx!(sql as string, (err) => {
            if (err) {
              const cb = input.at(-1);
              if (typeof cb === 'function') {
                return cb(err);
              }
              return;
            }
            isTrxBegun = true;
            options.onQuery!(input[0]);
            logger('[Fake transaction]: Query', input[0]);
            const result = queryTrx!.apply(globalTrxConnection, input as any);
            touchTrx(record);
            return result;
          });
          markSavepoint(record, savepointId);
          return run;
        }

        const firstParam = input[0];
        options.onQuery!(firstParam);
        logger('[Fake transaction]: Query', firstParam);
        const __sql__ = firstParam && firstParam.__sql__;
        if (__sql__) {
          firstParam.sql = __sql__;
        }

        const sql = extractSqlQuery(firstParam);
        const cb = input.at(-1);
        if (sql.startsWith('COMMIT')) {
          proxyConnection!.commit(cb);
          return this;
          // maybe confict with "ROLLBACK TO SAVEPOINT sp_1"
        } else if (/^ROLLBACK$/.test(sql)) {
          proxyConnection!.rollback(cb);
          return this;
        } else {
          const result = queryTrx!.apply(globalTrxConnection, input as any);
          touchTrx(record);
          return result;
        }
      };

      proxyConnection.commit = function (...input: [callback: (err: mysql.QueryError | null) => void]) {
        logger('==== FAKE commit ====');
        openTrx.delete(savepointId);
        const output = addCustomSql('release', input, savepointId);
        return proxyConnection.query.apply(globalTrxConnection, output as any);
      };

      proxyConnection.rollback = function (...input: [callback: (err: mysql.QueryError | null) => void]) {
        logger('===== FAKE rollback =====');
        const conflict = rollbackConflict(savepointId, record);
        if (conflict) {
          const cb = input.at(-1) as any;
          if (typeof cb === 'function') {
            return cb(conflict);
          }
          throw conflict;
        }
        openTrx.delete(savepointId);
        const output = addCustomSql('rollback', input, savepointId);
        return proxyConnection.query.apply(globalTrxConnection, output as any);
      };

      const cb = input.at(-1) as ((err: mysql.QueryError | null) => void) | undefined;
      if (typeof cb === 'function') {
        return cb(null);
      }
    };

    return cb(null, proxyConnection);
  };

  return pool;
};

mysql.createConnection = function (inputConfig) {
  const connection = createConnectionOrigin(inputConfig);
  const queryOrigin: mysql.Connection['query'] = connection.query.bind(connection);

  connection.query = connection.execute = function (...input) {
    if (!patchActivated) {
      return queryOrigin.apply(connection, input as any);
    }

    const p = ensureGlobalTrx(inputConfig);
    const sql: string = extractSqlQuery(input[0]);

    p
      .then(() => {
        // eslint-disable-next-line promise/always-return
        if (sql.startsWith('BEGIN') || sql.startsWith('START TRANSACTION')) {
          connection.beginTransaction(input.at(-1));
        } else {
          globalTrxConnection!.query.apply(globalTrxConnection, input as any);
        }
      })
      .catch((err) => {
        const cb = input.at(-1);
        if (typeof cb === 'function') {
          // eslint-disable-next-line promise/no-callback-in-promise
          return cb(err);
        } else {
          console.error('createConnection: ', err);
        }
      }) as unknown as mysql.Query;
    return this;
  };
  const queryBeforeStartTrx = (connection.query =
    connection.execute as unknown as typeof connection.query) as unknown as typeof connection.query &
    typeof connection.execute;

  const beginTransactionOrigin = connection.beginTransaction;

  connection.beginTransaction = async function (...input: [callback: (err: mysql.QueryError | null) => void]) {
    if (!patchActivated) {
      return beginTransactionOrigin.apply(connection, input as any);
    }

    const p = ensureGlobalTrx(inputConfig);

    const savepointId = counterSavepointId++;
    const output = addCustomSql('savepoint', input, savepointId);
    // We will start transaction (call "savepoint") when first query was triggered.
    // Briefly, we start transaction only at first query
    let isTrxBegun = false;
    const record = newTrxRecord();

    connection.query = connection.execute = function (...input) {
      if (!patchActivated) {
        return queryOrigin.apply(connection, input as any);
      }
      const firstParam = input[0];
      const cb = input.at(-1);

      // if transaction wasn't started (nothing queries were executed)
      // but already call "rollback" then we call only callback (mikroORM use case)
      if (!isTrxBegun && /^ROLLBACK$/.test(extractSqlQuery(input[0]))) {
        connection.rollback(cb);
        return this;
      }

      const queryTrx = globalTrxConnection!.query;
      // if transaction not begun then executed "begin" or "start transaction" and call neccessary sql query
      if (!isTrxBegun) {
        const firstParamForBeginTransaction = output[0];
        options.onQuery!(firstParamForBeginTransaction as mysql.QueryOptions);
        logger('[Fake transaction]: Query (for start transaction): ', output[0]);
        const sql =
          firstParamForBeginTransaction &&
          typeof firstParamForBeginTransaction !== 'string' &&
          typeof firstParamForBeginTransaction !== 'function' &&
          firstParamForBeginTransaction.__sql__;
        const run = queryTrx(sql as string, (err) => {
          if (err) {
            if (typeof cb === 'function') {
              return cb(err);
            }
            return;
          }
          isTrxBegun = true;
          options.onQuery!(firstParam);
          logger('[Fake transaction]: Query', firstParam);
          const result = queryTrx.apply(globalTrxConnection, input as any);
          touchTrx(record);
          return result;
        });
        markSavepoint(record, savepointId);
        return run;
      }

      const __sql__ = firstParam && firstParam.__sql__;
      if (__sql__) {
        firstParam.sql = __sql__;
      }

      const sql = extractSqlQuery(firstParam);

      if (sql.startsWith('COMMIT')) {
        connection.commit(cb);
        return this;
      } else if (/^ROLLBACK$/.test(sql)) {
        connection.rollback(cb);
        return this;
      } else {
        options.onQuery!(firstParam);
        logger('[Fake transaction]: Query', firstParam);
        const result = queryTrx!.apply(globalTrxConnection, input as any);
        touchTrx(record);
        return result;
      }
    };

    connection.commit = function (...input: [callback?: (err: mysql.QueryError | null) => void]) {
      logger('==== FAKE commit ====');
      openTrx.delete(savepointId);
      const output = addCustomSql('release', input, savepointId);
      const cbOrigin = output[output.length - 1];
      output[output.length - 1] = function (err, result) {
        if (err) {
          if (typeof cbOrigin === 'function') {
            cbOrigin(err);
          }
        } else {
          connection.query = connection.execute = queryBeforeStartTrx;
          if (typeof cbOrigin === 'function') {
            cbOrigin(null, result);
          }
        }
      };
      return globalTrxConnection!.query.apply(globalTrxConnection, output as any);
    };

    connection.rollback = function (...input: [callback?: (err: mysql.QueryError | null) => void]) {
      logger('===== FAKE rollback =====');
      const conflict = rollbackConflict(savepointId, record);
      if (conflict) {
        const cb = input.at(-1) as any;
        if (typeof cb === 'function') {
          return cb(conflict);
        }
        throw conflict;
      }
      openTrx.delete(savepointId);
      const output = addCustomSql('rollback', input, savepointId);
      const cbOrigin = output[output.length - 1];
      output[output.length - 1] = function (err, result) {
        if (err) {
          if (typeof cbOrigin === 'function') {
            cbOrigin(err);
          }
        } else {
          connection.query = connection.execute = queryBeforeStartTrx;
          if (typeof cbOrigin === 'function') {
            cbOrigin(null, result);
          }
        }
      };

      // if transaction wasn't started (nothing queries were executed)
      // but already call "rollback" then we call only callback (mikroORM use case)
      if (!isTrxBegun) {
        const cb = output.at(-1);
        return cb();
      } else {
        return globalTrxConnection!.query.apply(globalTrxConnection, output as any);
      }
    };

    const cb = input.at(-1) as ((err?: mysql.QueryError | null) => void) | undefined;

    try {
      await p;
    } catch (err) {
      if (typeof cb === 'function') {
        return cb(err as mysql.QueryError);
      }
      return;
    }
    if (typeof cb === 'function') {
      return cb();
    }
  };

  return connection;
};

export async function startTransaction({
  isolationLevel,
  onQuery,
}: { isolationLevel?: IsolationLevel; onQuery?: (input: string | mysql.QueryOptions) => void } = {}) {
  if (globalTrxConnection) {
    // leftover transaction of a previous (failed) test must not leak into this one
    await rollbackGlobalTrx().catch((err) => logger('[startTransaction]: leftover rollback error', err));
  }
  options.isolationLevel = isolationLevel;
  options.onQuery = onQuery || function () {};

  patchActivated = true;

  return {
    async rollback() {
      logger('🚀 ~ rollback ~ connectionGlobalTrx:', Boolean(globalTrxConnection));
      logger('🚀 ~ rollback ~ rollbackOrigin:', Boolean(rollbackOrigin));
      await rollbackGlobalTrx();
    },
  };
}

async function rollbackGlobalTrx() {
  try {
    if (globalTrxConnection) {
      globalTrxConnection.release = releaseOrigin;
    }
    if (rollbackOrigin) {
      const rollback = rollbackOrigin;
      await new Promise<void>((resolve, reject) => {
        rollback.call(globalTrxConnection, function (err) {
          err ? reject(err) : resolve();
        });
      });
      rollbackOrigin = undefined;
    }
  } finally {
    globalTrxConnection?.destroy();
    globalTrxConnection = undefined;
    initPromise = undefined;
    openTrx.clear();
    patchActivated = false;
  }
}

export function unPatch() {
  mysql.createConnection = createConnectionOrigin;
  mysql.createPool = createPoolOrigin;
  if (pool && getConnectionOrigin) {
    pool.getConnection = getConnectionOrigin;
  }
  globalTrxConnection = undefined;
  initPromise = undefined;
  openTrx.clear();
  patchActivated = false;
}

export function setDebug(debugMode: boolean) {
  DEBUG = debugMode;
}

function ensureGlobalTrx(connectionConfig?: string | mysql.ConnectionConfig): Promise<void> {
  if (!initPromise) {
    initPromise = initGlobalTrx({ connectionConfig }).catch((err) => {
      initPromise = undefined;
      throw err;
    });
  }
  return initPromise;
}

async function initGlobalTrx({ connectionConfig }: { connectionConfig?: string | mysql.ConnectionConfig } = {}) {
  globalTrxConnection = await createGlobalTrx(
    !connectionConfig
      ? { getConnection: getConnectionOrigin }
      : { createConnection: () => createConnectionOrigin(connectionConfig as any) },
    options.isolationLevel,
  );

  // save origin method
  releaseOrigin = globalTrxConnection.release;
  // disable release
  globalTrxConnection.release = () => undefined;

  // save origin methods
  rollbackOrigin = globalTrxConnection.rollback;
  const queryOrigin = globalTrxConnection.query.bind(globalTrxConnection);
  queryTrx = function (...input) {
    querySeq++;
    return queryOrigin.apply(globalTrxConnection, input as any);
  } as mysql.Connection['query'];

  globalTrxConnection.query = function (...input) {
    const firstParam = input[0];
    const __sql__ = firstParam && firstParam.__sql__;
    if (__sql__) {
      firstParam.sql = __sql__;
    }

    const sql = extractSqlQuery(firstParam);

    if (/TRANSACTION\s+ISOLATION\s+LEVEL/.test(sql)) {
      const cb = input.at(-1);
      if (typeof cb === 'function') {
        cb();
        return this;
      }
      return this;
    } else {
      options.onQuery!(firstParam);
      logger('[Connection]: Real query to DB: ', firstParam);
      return queryTrx!.apply(globalTrxConnection, input as any);
    }
  };
}

async function createGlobalTrx(
  input: {
    getConnection?: mysql.Pool['getConnection'];
    createConnection?: () => mysql.Connection;
  },
  isolationLevel?: IsolationLevel,
) {
  let connection: mysql.PoolConnection;
  if (input.getConnection) {
    const getConnection = input.getConnection;
    connection = await new Promise<mysql.PoolConnection>((resolve, reject) => {
      getConnection(function (err, connection) {
        return err ? reject(err) : resolve(connection);
      });
    });
  } else if (input.createConnection) {
    const connect = input.createConnection();
    (connect as mysql.PoolConnection).release = () => {
      connect.end(function (err) {
        if (err) {
          console.error(err);
        }
      });
    };
    connection = connect as mysql.PoolConnection;
  }

  if (isolationLevel) {
    // SELECT @@transaction_ISOLATION
    await new Promise((resolve, reject) => {
      connection.query(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`, function (err) {
        return err ? reject(err) : resolve(undefined);
      });
    });
  }
  return new Promise<mysql.PoolConnection>((resolve, reject) => {
    connection.beginTransaction((err) => {
      err ? reject(err) : resolve(connection);
    });
  });
}

function addCustomSql(
  commandType: 'savepoint' | 'release' | 'rollback',
  input: QueryOptions,
  savepointId: number,
): QueryOptionsPatched {
  let command: 'SAVEPOINT' | 'RELEASE SAVEPOINT' | 'ROLLBACK TO SAVEPOINT';
  if (commandType === 'savepoint') {
    command = 'SAVEPOINT';
  } else if (commandType === 'release') {
    command = 'RELEASE SAVEPOINT';
  } else {
    command = 'ROLLBACK TO SAVEPOINT';
  }
  let output: QueryOptionsPatched;
  if (input.length === 2 && input[0] && typeof input[0] === 'object') {
    output = [{ ...input[0], __sql__: `${command} sp_${savepointId}` }, input[1]];
  } else {
    output = [{ sql: '', __sql__: `${command} sp_${savepointId}` }, input[0]];
  }
  return output;
}
