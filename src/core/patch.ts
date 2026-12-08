import { extractSqlQuery, getAllPropsOfObj, IsolationLevel } from './lib';
import { MySQLTransactionTestError } from './errors';
import { TrxTracker } from './tracker';

// Structural view of the driver modules this core patches (mysql, mysql2). Query payloads
// stay `any` because they pass through untouched and their shapes differ per driver.
export type QueryFn = (...args: any[]) => any;

export interface DriverConnection {
  query: QueryFn;
  execute?: QueryFn;
  beginTransaction: QueryFn;
  commit: QueryFn;
  rollback: QueryFn;
  release?: QueryFn;
  destroy: () => void;
  end: (cb?: (err?: unknown) => void) => void;
}

export interface DriverPool {
  getConnection: QueryFn;
  end?: QueryFn;
}

export interface DriverModule {
  createPool(config: any): DriverPool;
  createConnection(config: any): DriverConnection;
}

// Shared implementation for the driver entries (src/mysql, src/mysql2). Each call creates
// an independent patch of the given driver module with its own transaction state.
export function createPatch<Q = any>(mysql: DriverModule) {
  const options: { isolationLevel?: IsolationLevel; onQuery?: (input: Q) => void } = {};
  let patchActivated = false;
  const createPoolOrigin = mysql.createPool;
  const createConnectionOrigin = mysql.createConnection;
  const patchedPools: Array<{ pool: DriverPool; getConnectionOrigin: QueryFn }> = [];
  let globalTrxConnection: DriverConnection | undefined;
  let releaseOrigin: QueryFn | undefined;
  let rollbackOrigin: QueryFn | undefined;
  let queryTrx: QueryFn | undefined;
  let initPromise: Promise<void> | undefined;

  const trxTracker = new TrxTracker();

  let DEBUG = false;
  const logger = (...input) => (DEBUG ? console.log.apply(console.log, input) : {});

  // mysql2 keeps query/execute in sync; plain mysql has no execute
  function assignQueryFn(connection: DriverConnection, fn: QueryFn) {
    connection.query = fn;
    if ('execute' in connection) {
      connection.execute = fn;
    }
  }

  mysql.createPool = function (config: any) {
    const pool = createPoolOrigin(config);
    const getConnectionOrigin = pool.getConnection.bind(pool);
    const entry = { pool, getConnectionOrigin };
    patchedPools.push(entry);
    // pools are held for unPatch; drop ended ones so the array does not grow forever
    const endOrigin = pool.end?.bind(pool);
    if (endOrigin) {
      pool.end = function (...args: any[]) {
        const index = patchedPools.indexOf(entry);
        if (index >= 0) {
          patchedPools.splice(index, 1);
        }
        return endOrigin(...args);
      };
    }

    pool.getConnection = async function (cb: any) {
      if (!patchActivated) {
        return getConnectionOrigin(cb);
      }

      if (!globalTrxConnection) {
        try {
          await ensureGlobalTrx({ getConnection: getConnectionOrigin });
        } catch (err) {
          return cb(err, null);
        }
      }
      // rollbackGlobalTrx may have run while ensureGlobalTrx was in flight
      const trxConnection = globalTrxConnection;
      if (!trxConnection) {
        return cb(new MySQLTransactionTestError('Not found transaction'), null);
      }

      const proxyConnection: Record<string, any> = {};
      // Rest operator can't copy properties from prototype of object
      const keys = getAllPropsOfObj(trxConnection);
      keys.forEach((el) => {
        proxyConnection[el] = (trxConnection as any)[el];
      });

      assignQueryFn(proxyConnection as DriverConnection, function (...input: any[]) {
        const firstParam = input[0];
        const sql: string = extractSqlQuery(firstParam);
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
          const result = queryTrx!.apply(trxConnection, input as any);
          trxTracker.markPlainWork();
          return result;
        }
      });

      proxyConnection.beginTransaction = function (...input: any[]) {
        if (!globalTrxConnection) {
          throw new MySQLTransactionTestError('Not found transaction');
        }

        const savepointId = trxTracker.nextSavepointId();
        const output = addCustomSql('savepoint', input, savepointId);
        // We will start transaction (call "savepoint") when first query was triggered
        // Briefly, we start transaction only at first query
        let isTrxBegun = false;
        const record = trxTracker.newTrxRecord();

        proxyConnection.query = function (...input: any[]) {
          // if transaction not begun then executed "begin" or "start transaction" and call neccessary sql query
          if (!isTrxBegun) {
            options.onQuery!(output[0]);
            logger('[Fake transaction]: Query', output[0]);
            const sql =
              output[0] && typeof output[0] !== 'string' && typeof output[0] !== 'function' && output[0].__sql__;
            const run = queryTrx!(sql as string, (err: any) => {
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
              const result = queryTrx!.apply(trxConnection, input as any);
              trxTracker.markQuery(record);
              return result;
            });
            trxTracker.markSavepoint(record, savepointId);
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
          } else if (/^ROLLBACK$/.test(sql)) {
            // maybe confict with "ROLLBACK TO SAVEPOINT sp_1"
            proxyConnection!.rollback(cb);
            return this;
          } else {
            const result = queryTrx!.apply(trxConnection, input as any);
            if (!__sql__) {
              trxTracker.markQuery(record);
            }
            return result;
          }
        };
        assignQueryFn(proxyConnection as DriverConnection, proxyConnection.query);

        proxyConnection.commit = function (...input: any[]) {
          logger('==== FAKE commit ====');
          if (!isTrxBegun) {
            // the savepoint was never issued (no queries ran): nothing to release
            const cb = input.at(-1);
            if (typeof cb === 'function') {
              return cb(null);
            }
            return;
          }
          trxTracker.closeSavepoint(savepointId);
          const output = addCustomSql('release', input, savepointId);
          return proxyConnection.query.apply(trxConnection, output as any);
        };

        proxyConnection.rollback = function (...input: any[]) {
          logger('===== FAKE rollback =====');
          const conflict = trxTracker.rollbackConflict(savepointId, record);
          if (conflict) {
            const cb = input.at(-1);
            if (typeof cb === 'function') {
              return cb(conflict);
            }
            throw conflict;
          }
          trxTracker.deleteSavepoint(savepointId);
          const output = addCustomSql('rollback', input, savepointId);
          if (!isTrxBegun) {
            // the savepoint was never issued (no queries ran): nothing to undo
            const cb = output.at(-1);
            if (typeof cb === 'function') {
              return cb();
            }
            return;
          }
          return proxyConnection.query.apply(trxConnection, output as any);
        };

        const cb = input.at(-1);
        if (typeof cb === 'function') {
          return cb(null);
        }
      };

      return cb(null, proxyConnection);
    };

    return pool;
  };

  mysql.createConnection = function (config: any) {
    const connection = createConnectionOrigin(config);
    const queryOrigin = connection.query.bind(connection);

    const outerQuery = function (...input: any[]) {
      if (!patchActivated) {
        return queryOrigin.apply(connection, input as any);
      }

      const p = ensureGlobalTrx({ connectionConfig: config });
      const sql = extractSqlQuery(input[0]);
      p.then(() => {
        // eslint-disable-next-line promise/always-return
        if (sql.startsWith('BEGIN') || sql.startsWith('START TRANSACTION')) {
          connection.beginTransaction(input.at(-1));
        } else {
          globalTrxConnection!.query.apply(globalTrxConnection, input as any);
          trxTracker.markPlainWork();
        }
      }).catch((err) => {
        const cb = input.at(-1);
        if (typeof cb === 'function') {
          // eslint-disable-next-line promise/no-callback-in-promise
          return cb(err);
        } else {
          console.error('createConnection: ', err);
        }
      });
      return this;
    };
    assignQueryFn(connection, outerQuery);
    const queryBeforeStartTrx = outerQuery;

    const beginTransactionOrigin = connection.beginTransaction;

    connection.beginTransaction = async function (...input: any[]) {
      if (!patchActivated) {
        return beginTransactionOrigin.apply(connection, input as any);
      }

      const p = ensureGlobalTrx({ connectionConfig: config });

      const savepointId = trxTracker.nextSavepointId();
      const output = addCustomSql('savepoint', input, savepointId);
      // We will start transaction (call "savepoint") when first query was triggered
      // Briefly, we start transaction only at first query
      let isTrxBegun = false;
      const record = trxTracker.newTrxRecord();

      const fakeQuery = function (...input: any[]) {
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

        const queryGlobalTrx = globalTrxConnection!.query;
        // if transaction not begun then executed "begin" or "start transaction" and call neccessary sql query
        if (!isTrxBegun) {
          const firstParamForBeginTransaction = output[0];
          options.onQuery!(firstParamForBeginTransaction);
          logger('[Fake transaction]: Query', output[0]);
          const sql =
            firstParamForBeginTransaction &&
            typeof firstParamForBeginTransaction !== 'string' &&
            typeof firstParamForBeginTransaction !== 'function' &&
            firstParamForBeginTransaction.__sql__;
          const run = queryGlobalTrx(sql as string, (err: any) => {
            if (err) {
              if (typeof cb === 'function') {
                return cb(err);
              }
              return;
            }
            isTrxBegun = true;
            options.onQuery!(firstParam);
            logger('[Fake transaction]: Query', firstParam);
            const result = queryGlobalTrx.apply(globalTrxConnection, input as any);
            trxTracker.markQuery(record);
            return result;
          });
          trxTracker.markSavepoint(record, savepointId);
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
          const result = queryGlobalTrx!.apply(globalTrxConnection, input as any);
          if (!__sql__) {
            trxTracker.markQuery(record);
          }
          return result;
        }
      };
      assignQueryFn(connection, fakeQuery);

      connection.commit = function (...input: any[]) {
        logger('==== FAKE commit ====');
        if (!isTrxBegun) {
          // the savepoint was never issued (no queries ran): nothing to release
          assignQueryFn(connection, queryBeforeStartTrx);
          const cb = input.at(-1);
          if (typeof cb === 'function') {
            return cb(null);
          }
          return;
        }
        trxTracker.closeSavepoint(savepointId);
        const output = addCustomSql('release', input, savepointId);
        const cbOrigin = output[output.length - 1];
        output[output.length - 1] = function (err, result) {
          if (err) {
            if (typeof cbOrigin === 'function') {
              cbOrigin(err);
            }
          } else {
            assignQueryFn(connection, queryBeforeStartTrx);
            if (typeof cbOrigin === 'function') {
              cbOrigin(null, result);
            }
          }
        };
        return globalTrxConnection!.query.apply(globalTrxConnection, output as any);
      };

      connection.rollback = function (...input: any[]) {
        logger('===== FAKE rollback =====');
        const conflict = trxTracker.rollbackConflict(savepointId, record);
        if (conflict) {
          const cb = input.at(-1);
          if (typeof cb === 'function') {
            return cb(conflict);
          }
          throw conflict;
        }
        trxTracker.deleteSavepoint(savepointId);
        const output = addCustomSql('rollback', input, savepointId);
        const cbOrigin = output[output.length - 1];
        output[output.length - 1] = function (err, result) {
          if (err) {
            if (typeof cbOrigin === 'function') {
              cbOrigin(err);
            }
          } else {
            assignQueryFn(connection, queryBeforeStartTrx);
            if (typeof cbOrigin === 'function') {
              cbOrigin(null, result);
            }
          }
        };

        // if transaction wasn't started (nothing queries were executed)
        // but already call "rollback" then we call only callback (mikroORM use case)
        if (!isTrxBegun) {
          assignQueryFn(connection, queryBeforeStartTrx);
          const cb = output.at(-1);
          if (typeof cb === 'function') {
            return cb();
          }
          return;
        } else {
          return globalTrxConnection!.query.apply(globalTrxConnection, output as any);
        }
      };

      const cb = input.at(-1);

      try {
        await p;
      } catch (err) {
        if (typeof cb === 'function') {
          return cb(err);
        }
        return;
      }
      if (typeof cb === 'function') {
        return cb(null);
      }
    };

    return connection;
  };

  async function startTransaction({
    isolationLevel,
    onQuery,
  }: { isolationLevel?: IsolationLevel; onQuery?: (input: Q) => void } = {}) {
    if (globalTrxConnection) {
      // leftover transaction of a previous (failed) test must not leak into this one
      await rollbackGlobalTrx().catch((err) => logger('[startTransaction]: leftover rollback error', err));
    }
    options.isolationLevel = isolationLevel;
    options.onQuery = onQuery || function () {};

    patchActivated = true;

    return {
      async rollback() {
        logger('🚀 ~ rollback ~ globalTrxConnection:', Boolean(globalTrxConnection));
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
          rollback(function (err: any) {
            err ? reject(err) : resolve();
          });
        });
        rollbackOrigin = undefined;
      }
    } finally {
      globalTrxConnection?.destroy();
      globalTrxConnection = undefined;
      initPromise = undefined;
      trxTracker.clear();
      patchActivated = false;
    }
  }

  async function unPatch() {
    mysql.createConnection = createConnectionOrigin;
    mysql.createPool = createPoolOrigin;
    for (const entry of patchedPools) {
      entry.pool.getConnection = entry.getConnectionOrigin;
    }
    patchedPools.length = 0;
    await rollbackGlobalTrx().catch((err) => logger('[unPatch]: rollback error', err));
  }

  function setDebug(debugMode: boolean) {
    DEBUG = debugMode;
  }

  function ensureGlobalTrx(input: { connectionConfig?: any; getConnection?: QueryFn } = {}): Promise<void> {
    if (!initPromise) {
      initPromise = initGlobalTrx(input).catch((err) => {
        initPromise = undefined;
        throw err;
      });
    }
    return initPromise;
  }

  async function initGlobalTrx({
    connectionConfig,
    getConnection,
  }: { connectionConfig?: any; getConnection?: QueryFn } = {}) {
    globalTrxConnection = await createGlobalTrx(
      connectionConfig ? { createConnection: () => createConnectionOrigin(connectionConfig) } : { getConnection },
      options.isolationLevel,
    );

    // save origin method
    releaseOrigin = globalTrxConnection.release;
    // disable release
    globalTrxConnection.release = () => undefined;

    // save origin methods
    rollbackOrigin = globalTrxConnection.rollback.bind(globalTrxConnection);
    const queryOrigin = globalTrxConnection.query.bind(globalTrxConnection);
    queryTrx = function (...input: any[]) {
      trxTracker.countQuery();
      return queryOrigin.apply(globalTrxConnection, input as any);
    };

    // mysql2's execute must go through the same interception as query
    assignQueryFn(globalTrxConnection, function (...input: any[]) {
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
        logger('[Connection]: query: ', firstParam);
        return queryTrx!.apply(globalTrxConnection, input as any);
      }
    });
  }

  async function createGlobalTrx(
    input: { getConnection?: QueryFn; createConnection?: () => DriverConnection },
    isolationLevel?: IsolationLevel,
  ) {
    let connection!: DriverConnection;
    if (input.getConnection) {
      const getConnection = input.getConnection;
      connection = await new Promise<DriverConnection>((resolve, reject) => {
        getConnection(function (err: any, connection: DriverConnection) {
          return err ? reject(err) : resolve(connection);
        });
      });
    } else if (input.createConnection) {
      const connect = input.createConnection();
      connect.release = () => {
        connect.end(function (err: any) {
          if (err) {
            console.error(err);
          }
        });
      };
      connection = connect;
    }

    if (isolationLevel) {
      // SELECT @@transaction_ISOLATION
      await new Promise((resolve, reject) => {
        connection.query(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`, function (err: any) {
          return err ? reject(err) : resolve(undefined);
        });
      });
    }
    return new Promise<DriverConnection>((resolve, reject) => {
      connection.beginTransaction((err: any) => {
        err ? reject(err) : resolve(connection);
      });
    });
  }

  function addCustomSql(commandType: 'savepoint' | 'release' | 'rollback', input: any[], savepointId: number): any[] {
    let command: 'SAVEPOINT' | 'RELEASE SAVEPOINT' | 'ROLLBACK TO SAVEPOINT';
    if (commandType === 'savepoint') {
      command = 'SAVEPOINT';
    } else if (commandType === 'release') {
      command = 'RELEASE SAVEPOINT';
    } else {
      command = 'ROLLBACK TO SAVEPOINT';
    }
    // only a real callback belongs in the callback slot: query('COMMIT') without one
    // would otherwise forward its SQL string to the driver as a stray values argument
    const cb = typeof input.at(-1) === 'function' ? input.at(-1) : undefined;
    if (input.length === 2 && input[0] && typeof input[0] === 'object') {
      return [{ ...input[0], __sql__: `${command} sp_${savepointId}` }, cb];
    }
    return [{ sql: '', __sql__: `${command} sp_${savepointId}` }, cb];
  }

  return { startTransaction, unPatch, setDebug };
}
