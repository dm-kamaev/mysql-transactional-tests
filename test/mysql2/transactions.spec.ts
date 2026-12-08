import {
  startTransaction,
  unPatch,
  ParallelTransactionConflictError,
  MySQLTransactionTestError,
} from '../../src/mysql2';
import mysql from 'mysql2';
import MySQLClient from '../client/mysql2_client';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mysqlConfig = require('../mysql.config.json');

describe('[mysql2]: queries with transaction', () => {
  let mysqlClient: MySQLClient;
  let rollback;
  const dbName = mysqlConfig.database;

  beforeEach(() => {
    mysqlClient = new MySQLClient(mysqlConfig);
  });

  afterEach(() => {
    mysqlClient.close();
  });

  afterAll(() => {
    unPatch();
  });

  it('insert: commit', async () => {
    ({ rollback } = await startTransaction());
    const trx = await mysqlClient.beginTransaction();
    await trx.query(
      `INSERT INTO ${dbName}.employee SET first_name='Test', last_name='Test', age=35, sex='man', income=23405`,
    );
    await trx.commit();
    const result = await mysqlClient.query(`SELECT * FROM ${dbName}.employee`);
    expect(result).toHaveLength(4);

    await rollback();

    const result2 = await mysqlClient.query(`SELECT * FROM ${dbName}.employee`);
    expect(result2).toHaveLength(3);
  });

  it('insert: rollback', async () => {
    ({ rollback } = await startTransaction());
    const trx = await mysqlClient.beginTransaction();
    await trx.query(
      `INSERT INTO ${dbName}.employee SET first_name='Test', last_name='Test', age=35, sex='man', income=23405`,
    );
    await trx.rollback();
    const result = await mysqlClient.query(`SELECT * FROM ${dbName}.employee`);
    expect(result).toHaveLength(3);

    await rollback();

    const result2 = await mysqlClient.query(`SELECT * FROM ${dbName}.employee`);
    expect(result2).toHaveLength(3);
  });

  it('interleaved parallel transactions: rollback is rejected without data loss', async () => {
    ({ rollback } = await startTransaction());
    const trx1 = await mysqlClient.beginTransaction();
    const trx2 = await mysqlClient.beginTransaction();

    await trx2.query(
      `INSERT INTO ${dbName}.employee SET first_name='Par2', last_name='Test', age=35, sex='man', income=23405`,
    );
    await trx1.query(
      `INSERT INTO ${dbName}.employee SET first_name='Par1', last_name='Test', age=35, sex='man', income=23405`,
    );

    const err = await trx2.rollback().catch((e) => e);
    expect(err).toBeInstanceOf(ParallelTransactionConflictError);
    expect(err).toBeInstanceOf(MySQLTransactionTestError);

    await trx1.commit();
    const result: { first_name: string }[] = await mysqlClient.query(
      `SELECT first_name FROM ${dbName}.employee WHERE first_name LIKE 'Par%'`,
    );
    expect(result.map((row) => row.first_name).sort()).toEqual(['Par1', 'Par2']);

    await rollback();
  });

  it('insert: two parallel transcation, one commit, one rollback', async () => {
    ({ rollback } = await startTransaction());
    const trx1 = await mysqlClient.beginTransaction();
    const trx2 = await mysqlClient.beginTransaction();

    await trx1.query(
      `INSERT INTO ${dbName}.employee SET first_name='Test', last_name='Test', age=35, sex='man', income=23405`,
    );
    await trx2.query(
      `INSERT INTO ${dbName}.employee SET first_name='Test2', last_name='Test2', age=45, sex='woman', income=11000`,
    );

    await trx2.rollback();
    await trx1.commit();

    const result = await mysqlClient.query(`SELECT * FROM ${dbName}.employee`);
    expect(result).toHaveLength(4);

    const not_found = await mysqlClient.query(`SELECT * FROM ${dbName}.employee WHERE first_name='Test2' LIMIT 1`);
    expect(not_found).toHaveLength(0);

    await rollback();

    const result2 = await mysqlClient.query(`SELECT * FROM ${dbName}.employee`);
    expect(result2).toHaveLength(3);
  });

  it('starts one shared transaction for concurrent first queries', async () => {
    ({ rollback } = await startTransaction());
    const internalPool = (mysqlClient as unknown as { _pool: { _allConnections: { length: number } } })._pool;

    await Promise.all([mysqlClient.query('SELECT 1'), mysqlClient.query('SELECT 2')]);

    expect(internalPool._allConnections.length).toBe(1);
    await rollback();
    expect(internalPool._allConnections.length).toBe(0);
  });

  it('works when pool connection methods are called without callback', async () => {
    ({ rollback } = await startTransaction());
    const conn = await new Promise<mysql.PoolConnection>((resolve, reject) => {
      (mysqlClient as unknown as { _pool: mysql.Pool })._pool.getConnection((err, connection) =>
        err ? reject(err) : resolve(connection),
      );
    });

    expect(() => conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')).not.toThrow();
    expect(() => conn.query('BEGIN')).not.toThrow();

    await new Promise<void>((resolve, reject) => conn.query('SELECT 1', (err) => (err ? reject(err) : resolve())));
    await rollback();
  });

  it('rollback is rejected when a plain query would be lost', async () => {
    ({ rollback } = await startTransaction());
    const trx = await mysqlClient.beginTransaction();
    await trx.query(
      `INSERT INTO ${dbName}.employee SET first_name='PlainTrx', last_name='Test', age=35, sex='man', income=23405`,
    );
    await mysqlClient.query(
      `INSERT INTO ${dbName}.employee SET first_name='PlainQry', last_name='Test', age=35, sex='man', income=23405`,
    );

    const err = await trx.rollback().catch((e) => e);
    expect(err).toBeInstanceOf(ParallelTransactionConflictError);

    await trx.commit();
    const result: { first_name: string }[] = await mysqlClient.query(
      `SELECT first_name FROM ${dbName}.employee WHERE first_name LIKE 'Plain%'`,
    );
    expect(result.map((row) => row.first_name).sort()).toEqual(['PlainQry', 'PlainTrx']);

    await rollback();
  });

  it('rollback is rejected when committed sibling queries would be lost', async () => {
    ({ rollback } = await startTransaction());
    const trx1 = await mysqlClient.beginTransaction();
    const trx2 = await mysqlClient.beginTransaction();
    await trx1.query(
      `INSERT INTO ${dbName}.employee SET first_name='Sib1', last_name='Test', age=35, sex='man', income=23405`,
    );
    await trx2.query(
      `INSERT INTO ${dbName}.employee SET first_name='Sib2', last_name='Test', age=35, sex='man', income=23405`,
    );
    await trx2.commit();

    const err = await trx1.rollback().catch((e) => e);
    expect(err).toBeInstanceOf(ParallelTransactionConflictError);

    await trx1.commit();
    const result: { first_name: string }[] = await mysqlClient.query(
      `SELECT first_name FROM ${dbName}.employee WHERE first_name LIKE 'Sib%'`,
    );
    expect(result.map((row) => row.first_name).sort()).toEqual(['Sib1', 'Sib2']);

    await rollback();
  });

  it('startTransaction discards leftover transaction of a failed test', async () => {
    ({ rollback } = await startTransaction());
    const trx = await mysqlClient.beginTransaction();
    await trx.query(
      `INSERT INTO ${dbName}.employee SET first_name='Leftover', last_name='Test', age=35, sex='man', income=23405`,
    );

    ({ rollback } = await startTransaction());
    const result: { first_name: string }[] = await mysqlClient.query(
      `SELECT first_name FROM ${dbName}.employee WHERE first_name LIKE 'Leftover%'`,
    );
    expect(result).toHaveLength(0);

    await rollback();
  });

  it('insert via execute: commit', async () => {
    ({ rollback } = await startTransaction());
    const trx = await mysqlClient.beginTransaction();
    await new Promise<void>((resolve, reject) => {
      trx.connection.execute(
        `INSERT INTO ${dbName}.employee SET first_name='Exec', last_name='Test', age=35, sex='man', income=23405`,
        (err) => (err ? reject(err) : resolve()),
      );
    });
    await trx.commit();

    const result: { first_name: string }[] = await mysqlClient.query(
      `SELECT first_name FROM ${dbName}.employee WHERE first_name='Exec'`,
    );
    expect(result).toHaveLength(1);

    await rollback();

    const result2 = await mysqlClient.query(`SELECT * FROM ${dbName}.employee WHERE first_name='Exec'`);
    expect(result2).toHaveLength(0);
  });

  it('empty transaction: commit and rollback do not issue savepoint SQL', async () => {
    const queries: unknown[] = [];
    ({ rollback } = await startTransaction({ onQuery: (q) => queries.push(q) }));
    const trx1 = await mysqlClient.beginTransaction();
    await expect(trx1.commit()).resolves.toBeUndefined();
    const trx2 = await mysqlClient.beginTransaction();
    await expect(trx2.rollback()).resolves.toBeUndefined();

    expect(queries).toEqual([]);

    await rollback();
  });
});
