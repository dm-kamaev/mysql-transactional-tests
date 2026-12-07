"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ParallelTransactionConflictError = exports.MySQLTransactionTestError = void 0;
exports.startTransaction = startTransaction;
exports.unPatch = unPatch;
exports.setDebug = setDebug;
const mysql2_1 = __importDefault(require("mysql2"));
const lib_1 = require("./lib");
const options = {};
let patchActivated = false;
const createPoolOrigin = mysql2_1.default.createPool;
const createConnectionOrigin = mysql2_1.default.createConnection;
let pool;
let getConnectionOrigin;
let globalTrxConnection;
let initPromise;
let releaseOrigin;
let rollbackOrigin;
let queryTrx;
let counterSavepointId = 1;
let querySeq = 0;
const openTrx = new Map();
function newTrxRecord() {
    return { savepointSeq: -1, lastSeq: -1 };
}
function markSavepoint(record, savepointId) {
    record.savepointSeq = record.lastSeq = querySeq;
    openTrx.set(savepointId, record);
}
function touchTrx(record) {
    record.lastSeq = querySeq;
}
class MySQLTransactionTestError extends Error {
    constructor(message) {
        super(message);
        this.name = 'MySQLTransactionTestError';
    }
}
exports.MySQLTransactionTestError = MySQLTransactionTestError;
class ParallelTransactionConflictError extends MySQLTransactionTestError {
    constructor(savepointId, otherSavepointId) {
        super(`Cannot rollback transaction of SAVEPOINT sp_${savepointId}: query of another parallel transaction (SAVEPOINT sp_${otherSavepointId}) ` +
            'was executed after it and would be lost. Queries of parallel transactions must not interleave');
        this.name = 'ParallelTransactionConflictError';
    }
}
exports.ParallelTransactionConflictError = ParallelTransactionConflictError;
function rollbackConflict(savepointId, record) {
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
mysql2_1.default.createPool = function (config) {
    pool = createPoolOrigin(config);
    getConnectionOrigin = pool.getConnection.bind(pool);
    pool.getConnection = async function (cb) {
        if (!patchActivated) {
            return getConnectionOrigin(cb);
        }
        if (!globalTrxConnection) {
            try {
                await ensureGlobalTrx();
            }
            catch (err) {
                return cb(err, null);
            }
        }
        const proxyConnection = {};
        // Rest operator can't copy properties from prototype of object
        const keys = (0, lib_1.getAllPropsOfObj)(globalTrxConnection);
        keys.forEach((el) => {
            proxyConnection[el] = globalTrxConnection[el];
        });
        proxyConnection.query = function (...input) {
            const firstParam = input[0];
            const sql = (0, lib_1.extractSqlQuery)(firstParam);
            const cb = input.at(-1);
            if (sql.startsWith('BEGIN') || sql.startsWith('START TRANSACTION')) {
                proxyConnection.beginTransaction(cb);
                return this;
            }
            else if (/TRANSACTION\s+ISOLATION\s+LEVEL/.test(sql)) {
                if (typeof cb === 'function') {
                    cb();
                    return this;
                }
                return this;
            }
            else {
                options.onQuery(input[0]);
                return queryTrx.apply(globalTrxConnection, input);
            }
        };
        proxyConnection.beginTransaction = function (...input) {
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
                    options.onQuery(output[0]);
                    logger('[Fake transaction]: Query', output[0]);
                    const sql = output[0] && typeof output[0] !== 'string' && typeof output[0] !== 'function' && output[0].__sql__;
                    const run = queryTrx(sql, (err) => {
                        if (err) {
                            const cb = input.at(-1);
                            if (typeof cb === 'function') {
                                return cb(err);
                            }
                            return;
                        }
                        isTrxBegun = true;
                        options.onQuery(input[0]);
                        logger('[Fake transaction]: Query', input[0]);
                        const result = queryTrx.apply(globalTrxConnection, input);
                        touchTrx(record);
                        return result;
                    });
                    markSavepoint(record, savepointId);
                    return run;
                }
                const firstParam = input[0];
                options.onQuery(firstParam);
                logger('[Fake transaction]: Query', firstParam);
                const __sql__ = firstParam && firstParam.__sql__;
                if (__sql__) {
                    firstParam.sql = __sql__;
                }
                const sql = (0, lib_1.extractSqlQuery)(firstParam);
                const cb = input.at(-1);
                if (sql.startsWith('COMMIT')) {
                    proxyConnection.commit(cb);
                    return this;
                    // maybe confict with "ROLLBACK TO SAVEPOINT sp_1"
                }
                else if (/^ROLLBACK$/.test(sql)) {
                    proxyConnection.rollback(cb);
                    return this;
                }
                else {
                    const result = queryTrx.apply(globalTrxConnection, input);
                    touchTrx(record);
                    return result;
                }
            };
            proxyConnection.commit = function (...input) {
                logger('==== FAKE commit ====');
                openTrx.delete(savepointId);
                const output = addCustomSql('release', input, savepointId);
                return proxyConnection.query.apply(globalTrxConnection, output);
            };
            proxyConnection.rollback = function (...input) {
                logger('===== FAKE rollback =====');
                const conflict = rollbackConflict(savepointId, record);
                if (conflict) {
                    const cb = input.at(-1);
                    if (typeof cb === 'function') {
                        return cb(conflict);
                    }
                    throw conflict;
                }
                openTrx.delete(savepointId);
                const output = addCustomSql('rollback', input, savepointId);
                return proxyConnection.query.apply(globalTrxConnection, output);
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
mysql2_1.default.createConnection = function (inputConfig) {
    const connection = createConnectionOrigin(inputConfig);
    const queryOrigin = connection.query.bind(connection);
    connection.query = connection.execute = function (...input) {
        if (!patchActivated) {
            return queryOrigin.apply(connection, input);
        }
        const p = ensureGlobalTrx(inputConfig);
        const sql = (0, lib_1.extractSqlQuery)(input[0]);
        p
            .then(() => {
            // eslint-disable-next-line promise/always-return
            if (sql.startsWith('BEGIN') || sql.startsWith('START TRANSACTION')) {
                connection.beginTransaction(input.at(-1));
            }
            else {
                globalTrxConnection.query.apply(globalTrxConnection, input);
            }
        })
            .catch((err) => {
            const cb = input.at(-1);
            if (typeof cb === 'function') {
                // eslint-disable-next-line promise/no-callback-in-promise
                return cb(err);
            }
            else {
                console.error('createConnection: ', err);
            }
        });
        return this;
    };
    const queryBeforeStartTrx = (connection.query =
        connection.execute);
    const beginTransactionOrigin = connection.beginTransaction;
    connection.beginTransaction = async function (...input) {
        if (!patchActivated) {
            return beginTransactionOrigin.apply(connection, input);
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
                return queryOrigin.apply(connection, input);
            }
            const firstParam = input[0];
            const cb = input.at(-1);
            // if transaction wasn't started (nothing queries were executed)
            // but already call "rollback" then we call only callback (mikroORM use case)
            if (!isTrxBegun && /^ROLLBACK$/.test((0, lib_1.extractSqlQuery)(input[0]))) {
                connection.rollback(cb);
                return this;
            }
            const queryTrx = globalTrxConnection.query;
            // if transaction not begun then executed "begin" or "start transaction" and call neccessary sql query
            if (!isTrxBegun) {
                const firstParamForBeginTransaction = output[0];
                options.onQuery(firstParamForBeginTransaction);
                logger('[Fake transaction]: Query (for start transaction): ', output[0]);
                const sql = firstParamForBeginTransaction &&
                    typeof firstParamForBeginTransaction !== 'string' &&
                    typeof firstParamForBeginTransaction !== 'function' &&
                    firstParamForBeginTransaction.__sql__;
                const run = queryTrx(sql, (err) => {
                    if (err) {
                        if (typeof cb === 'function') {
                            return cb(err);
                        }
                        return;
                    }
                    isTrxBegun = true;
                    options.onQuery(firstParam);
                    logger('[Fake transaction]: Query', firstParam);
                    const result = queryTrx.apply(globalTrxConnection, input);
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
            const sql = (0, lib_1.extractSqlQuery)(firstParam);
            if (sql.startsWith('COMMIT')) {
                connection.commit(cb);
                return this;
            }
            else if (/^ROLLBACK$/.test(sql)) {
                connection.rollback(cb);
                return this;
            }
            else {
                options.onQuery(firstParam);
                logger('[Fake transaction]: Query', firstParam);
                const result = queryTrx.apply(globalTrxConnection, input);
                touchTrx(record);
                return result;
            }
        };
        connection.commit = function (...input) {
            logger('==== FAKE commit ====');
            openTrx.delete(savepointId);
            const output = addCustomSql('release', input, savepointId);
            const cbOrigin = output[output.length - 1];
            output[output.length - 1] = function (err, result) {
                if (err) {
                    if (typeof cbOrigin === 'function') {
                        cbOrigin(err);
                    }
                }
                else {
                    connection.query = connection.execute = queryBeforeStartTrx;
                    if (typeof cbOrigin === 'function') {
                        cbOrigin(null, result);
                    }
                }
            };
            return globalTrxConnection.query.apply(globalTrxConnection, output);
        };
        connection.rollback = function (...input) {
            logger('===== FAKE rollback =====');
            const conflict = rollbackConflict(savepointId, record);
            if (conflict) {
                const cb = input.at(-1);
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
                }
                else {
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
            }
            else {
                return globalTrxConnection.query.apply(globalTrxConnection, output);
            }
        };
        const cb = input.at(-1);
        try {
            await p;
        }
        catch (err) {
            if (typeof cb === 'function') {
                return cb(err);
            }
            return;
        }
        if (typeof cb === 'function') {
            return cb();
        }
    };
    return connection;
};
async function startTransaction({ isolationLevel, onQuery, } = {}) {
    if (globalTrxConnection) {
        // leftover transaction of a previous (failed) test must not leak into this one
        await rollbackGlobalTrx().catch((err) => logger('[startTransaction]: leftover rollback error', err));
    }
    options.isolationLevel = isolationLevel;
    options.onQuery = onQuery || function () { };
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
            await new Promise((resolve, reject) => {
                rollback.call(globalTrxConnection, function (err) {
                    err ? reject(err) : resolve();
                });
            });
            rollbackOrigin = undefined;
        }
    }
    finally {
        globalTrxConnection?.destroy();
        globalTrxConnection = undefined;
        initPromise = undefined;
        openTrx.clear();
        patchActivated = false;
    }
}
function unPatch() {
    mysql2_1.default.createConnection = createConnectionOrigin;
    mysql2_1.default.createPool = createPoolOrigin;
    if (pool && getConnectionOrigin) {
        pool.getConnection = getConnectionOrigin;
    }
    globalTrxConnection = undefined;
    initPromise = undefined;
    openTrx.clear();
    patchActivated = false;
}
function setDebug(debugMode) {
    DEBUG = debugMode;
}
function ensureGlobalTrx(connectionConfig) {
    if (!initPromise) {
        initPromise = initGlobalTrx({ connectionConfig }).catch((err) => {
            initPromise = undefined;
            throw err;
        });
    }
    return initPromise;
}
async function initGlobalTrx({ connectionConfig } = {}) {
    globalTrxConnection = await createGlobalTrx(!connectionConfig
        ? { getConnection: getConnectionOrigin }
        : { createConnection: () => createConnectionOrigin(connectionConfig) }, options.isolationLevel);
    // save origin method
    releaseOrigin = globalTrxConnection.release;
    // disable release
    globalTrxConnection.release = () => undefined;
    // save origin methods
    rollbackOrigin = globalTrxConnection.rollback;
    const queryOrigin = globalTrxConnection.query.bind(globalTrxConnection);
    queryTrx = function (...input) {
        querySeq++;
        return queryOrigin.apply(globalTrxConnection, input);
    };
    globalTrxConnection.query = function (...input) {
        const firstParam = input[0];
        const __sql__ = firstParam && firstParam.__sql__;
        if (__sql__) {
            firstParam.sql = __sql__;
        }
        const sql = (0, lib_1.extractSqlQuery)(firstParam);
        if (/TRANSACTION\s+ISOLATION\s+LEVEL/.test(sql)) {
            const cb = input.at(-1);
            if (typeof cb === 'function') {
                cb();
                return this;
            }
            return this;
        }
        else {
            options.onQuery(firstParam);
            logger('[Connection]: Real query to DB: ', firstParam);
            return queryTrx.apply(globalTrxConnection, input);
        }
    };
}
async function createGlobalTrx(input, isolationLevel) {
    let connection;
    if (input.getConnection) {
        const getConnection = input.getConnection;
        connection = await new Promise((resolve, reject) => {
            getConnection(function (err, connection) {
                return err ? reject(err) : resolve(connection);
            });
        });
    }
    else if (input.createConnection) {
        const connect = input.createConnection();
        connect.release = () => {
            connect.end(function (err) {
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
            connection.query(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`, function (err) {
                return err ? reject(err) : resolve(undefined);
            });
        });
    }
    return new Promise((resolve, reject) => {
        connection.beginTransaction((err) => {
            err ? reject(err) : resolve(connection);
        });
    });
}
function addCustomSql(commandType, input, savepointId) {
    let command;
    if (commandType === 'savepoint') {
        command = 'SAVEPOINT';
    }
    else if (commandType === 'release') {
        command = 'RELEASE SAVEPOINT';
    }
    else {
        command = 'ROLLBACK TO SAVEPOINT';
    }
    let output;
    if (input.length === 2 && input[0] && typeof input[0] === 'object') {
        output = [{ ...input[0], __sql__: `${command} sp_${savepointId}` }, input[1]];
    }
    else {
        output = [{ sql: '', __sql__: `${command} sp_${savepointId}` }, input[0]];
    }
    return output;
}
