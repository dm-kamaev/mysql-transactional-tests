"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ADAPTER_NAME = exports.ParallelTransactionConflictError = exports.MySQLTransactionTestError = exports.setDebug = exports.unPatch = exports.startTransaction = void 0;
exports.createPrismaAdapterFactory = createPrismaAdapterFactory;
const mysql2_1 = __importDefault(require("mysql2"));
const lib_1 = require("./lib");
// Loads the mysql2 entry for its driver patch (all queries join the per-test transaction) and shared API.
// Extension-less require resolves to ../mysql2/index.ts under ts-jest and to ../mysql2/index.js in the published package.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mysql2Entry = require('../mysql2/index');
exports.startTransaction = mysql2Entry.startTransaction;
exports.unPatch = mysql2Entry.unPatch;
exports.setDebug = mysql2Entry.setDebug;
exports.MySQLTransactionTestError = mysql2Entry.MySQLTransactionTestError;
exports.ParallelTransactionConflictError = mysql2Entry.ParallelTransactionConflictError;
exports.ADAPTER_NAME = 'mysql-transactional-tests/prisma';
const LIBRARY_ISOLATION_LEVELS = [
    'READ UNCOMMITTED',
    'READ COMMITTED',
    'REPEATABLE READ',
    'SERIALIZABLE',
];
const SAFE_SAVEPOINT = /^[A-Za-z0-9_]+$/;
function runQuery(conn, opts) {
    return new Promise((resolve, reject) => {
        conn.query(opts, (err, rows, fields) => err ? reject(err) : resolve({ rows, fields }));
    });
}
async function perform(run, query, mode) {
    try {
        const values = query.args.map((arg, i) => (0, lib_1.mapArg)(arg, query.argTypes[i]));
        const { rows, fields } = await run({
            sql: query.sql,
            values: values,
            rowsAsArray: true,
            dateStrings: true,
            supportBigNumbers: true,
            bigNumberStrings: true,
            typeCast: lib_1.typeCast,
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
            columnTypes: fields.map(lib_1.mapColumnType),
            rows: rows.map((row) => (0, lib_1.mapRow)(row, fields)),
            lastInsertId,
        };
    }
    catch (error) {
        throw new lib_1.DriverAdapterError((0, lib_1.convertDriverError)(error));
    }
}
async function runControl(conn, sql) {
    try {
        await runQuery(conn, { sql });
    }
    catch (error) {
        throw new lib_1.DriverAdapterError((0, lib_1.convertDriverError)(error));
    }
}
function promisifyCallback(fn) {
    return new Promise((resolve, reject) => {
        fn((err, result) => (err ? reject(err) : resolve(result)));
    });
}
class PrismaMysql2Transaction {
    conn;
    provider = 'mysql';
    adapterName = exports.ADAPTER_NAME;
    options = { usePhantomQuery: true };
    finished = false;
    touched = false;
    constructor(conn) {
        this.conn = conn;
    }
    queryRaw(query) {
        this.touched = true;
        return perform((opts) => runQuery(this.conn, opts), query, 'queryRaw');
    }
    executeRaw(query) {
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
    async createSavepoint(name) {
        this.touched = true;
        await runControl(this.conn, `SAVEPOINT ${safeSavepoint(name)}`);
    }
    async rollbackToSavepoint(name) {
        this.touched = true;
        await runControl(this.conn, `ROLLBACK TO SAVEPOINT ${safeSavepoint(name)}`);
    }
    async releaseSavepoint(name) {
        this.touched = true;
        await runControl(this.conn, `RELEASE SAVEPOINT ${safeSavepoint(name)}`);
    }
}
function safeSavepoint(name) {
    if (!SAFE_SAVEPOINT.test(name)) {
        throw new Error(`Invalid savepoint name: ${name}`);
    }
    return name;
}
class PrismaMysql2Adapter {
    pool;
    config;
    provider = 'mysql';
    adapterName = exports.ADAPTER_NAME;
    constructor(pool, config) {
        this.pool = pool;
        this.config = config;
    }
    queryRaw(query) {
        return perform((opts) => runQuery(this.pool, opts), query, 'queryRaw');
    }
    executeRaw(query) {
        return perform((opts) => runQuery(this.pool, opts), query, 'executeRaw');
    }
    executeScript() {
        throw new Error('executeScript is not supported by mysql-transactional-tests/prisma');
    }
    async startTransaction(isolationLevel) {
        // per-transaction isolation cannot be changed once the shared test transaction is open;
        // set it on the library-level startTransaction({ isolationLevel }) instead
        if (isolationLevel && !LIBRARY_ISOLATION_LEVELS.includes(isolationLevel)) {
            throw new lib_1.DriverAdapterError({ kind: 'InvalidIsolationLevel', level: isolationLevel });
        }
        let conn;
        try {
            conn = await promisifyCallback((cb) => this.pool.getConnection(cb));
        }
        catch (error) {
            throw new lib_1.DriverAdapterError((0, lib_1.convertDriverError)(error));
        }
        try {
            // dedicated connection per transaction: patched beginTransaction maps to SAVEPOINT
            await promisifyCallback((cb) => conn.beginTransaction(cb));
        }
        catch (error) {
            conn.release();
            throw new lib_1.DriverAdapterError((0, lib_1.convertDriverError)(error));
        }
        return new PrismaMysql2Transaction(conn);
    }
    getConnectionInfo() {
        // shortcut: assumes MySQL >= 8.0.13 (relation joins), probe SELECT VERSION() if older servers matter
        return { schemaName: this.config.database, supportsRelationJoins: true };
    }
    dispose() {
        // the shared test transaction holds a pooled connection with release disabled;
        // the pool is intentionally kept for the lifetime of the test process
        return Promise.resolve();
    }
}
function createPrismaAdapterFactory(config) {
    let pool;
    return {
        provider: 'mysql',
        adapterName: exports.ADAPTER_NAME,
        async connect() {
            pool = pool || mysql2_1.default.createPool(config);
            return new PrismaMysql2Adapter(pool, config);
        },
    };
}
