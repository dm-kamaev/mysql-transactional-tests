import {
  startTransaction,
  unPatch,
  ParallelTransactionConflictError,
  MySQLTransactionTestError,
} from '../../src/mysql2';
import mysql from 'mysql2';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mysqlConfig = require('../mysql.config.json');

function q<T = unknown>(connection: mysql.Connection, sql: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    connection.query(sql, (err, rows) => (err ? reject(err) : resolve(rows as T)));
  });
}

describe('[mysql2]: rollback to savepoint (createConnection)', () => {
  let rollback: () => Promise<void>;
  const dbName = mysqlConfig.database;

  beforeEach(async () => {
    ({ rollback } = await startTransaction());
  });

  afterEach(async () => {
    await rollback();
  });

  afterAll(() => {
    unPatch();
  });

  it('rollback to savepoint undoes only queries after savepoint', async () => {
    const connection = mysql.createConnection(mysqlConfig);
    await q(connection, 'START TRANSACTION;');
    await q(
      connection,
      `INSERT INTO ${dbName}.employee SET first_name='Sav1', last_name='Test', age=35, sex='man', income=23405`,
    );
    await q(connection, 'SAVEPOINT manual_sav;');
    await q(
      connection,
      `INSERT INTO ${dbName}.employee SET first_name='Sav2', last_name='Test', age=35, sex='man', income=23405`,
    );
    await q(connection, 'ROLLBACK TO SAVEPOINT manual_sav;');

    const result = await q<{ first_name: string }[]>(
      connection,
      `SELECT first_name FROM ${dbName}.employee WHERE first_name LIKE 'Sav%'`,
    );
    expect(result).toHaveLength(1);
    expect(result[0].first_name).toBe('Sav1');
    connection.end();
  });

  it('two parallel transactions, one commit, one rollback', async () => {
    const connection1 = mysql.createConnection(mysqlConfig);
    const connection2 = mysql.createConnection(mysqlConfig);
    await q(connection1, 'START TRANSACTION;');
    await q(connection2, 'START TRANSACTION;');
    await q(
      connection1,
      `INSERT INTO ${dbName}.employee SET first_name='Sav2', last_name='Test', age=35, sex='man', income=23405`,
    );
    await q(
      connection2,
      `INSERT INTO ${dbName}.employee SET first_name='Sav3', last_name='Test', age=35, sex='man', income=23405`,
    );
    await q(connection2, 'ROLLBACK;');
    await q(connection1, 'COMMIT;');

    const result = await q<{ first_name: string }[]>(
      connection1,
      `SELECT first_name FROM ${dbName}.employee WHERE first_name LIKE 'Sav%'`,
    );
    expect(result).toHaveLength(1);
    expect(result[0].first_name).toBe('Sav2');
    connection1.end();
    connection2.end();
  });

  it('interleaved parallel transactions: rollback is rejected without data loss', async () => {
    const connection1 = mysql.createConnection(mysqlConfig);
    const connection2 = mysql.createConnection(mysqlConfig);
    await q(connection1, 'START TRANSACTION;');
    await q(connection2, 'START TRANSACTION;');
    await q(
      connection2,
      `INSERT INTO ${dbName}.employee SET first_name='Par2', last_name='Test', age=35, sex='man', income=23405`,
    );
    await q(
      connection1,
      `INSERT INTO ${dbName}.employee SET first_name='Par1', last_name='Test', age=35, sex='man', income=23405`,
    );

    const err = await q(connection2, 'ROLLBACK;').catch((e) => e);
    expect(err).toBeInstanceOf(ParallelTransactionConflictError);
    expect(err).toBeInstanceOf(MySQLTransactionTestError);

    await q(connection1, 'COMMIT;');
    const result = await q<{ first_name: string }[]>(
      connection1,
      `SELECT first_name FROM ${dbName}.employee WHERE first_name LIKE 'Par%'`,
    );
    expect(result.map((row) => row.first_name).sort()).toEqual(['Par1', 'Par2']);
    connection1.end();
    connection2.end();
  });

  it('rollback to savepoint is rejected when a plain query would be lost', async () => {
    const connection1 = mysql.createConnection(mysqlConfig);
    const connection2 = mysql.createConnection(mysqlConfig);
    await q(connection1, 'START TRANSACTION;');
    await q(
      connection1,
      `INSERT INTO ${dbName}.employee SET first_name='PlainC1', last_name='Test', age=35, sex='man', income=23405`,
    );
    await q(
      connection2,
      `INSERT INTO ${dbName}.employee SET first_name='PlainC2', last_name='Test', age=35, sex='man', income=23405`,
    );

    const err = await q(connection1, 'ROLLBACK;').catch((e) => e);
    expect(err).toBeInstanceOf(ParallelTransactionConflictError);

    await q(connection1, 'COMMIT;');
    const result = await q<{ first_name: string }[]>(
      connection1,
      `SELECT first_name FROM ${dbName}.employee WHERE first_name LIKE 'Plain%'`,
    );
    expect(result.map((row) => row.first_name).sort()).toEqual(['PlainC1', 'PlainC2']);
    connection1.end();
    connection2.end();
  });

  it('rollback to savepoint is rejected when committed sibling queries would be lost', async () => {
    const connection1 = mysql.createConnection(mysqlConfig);
    const connection2 = mysql.createConnection(mysqlConfig);
    await q(connection1, 'START TRANSACTION;');
    await q(connection2, 'START TRANSACTION;');
    await q(
      connection1,
      `INSERT INTO ${dbName}.employee SET first_name='SibC1', last_name='Test', age=35, sex='man', income=23405`,
    );
    await q(
      connection2,
      `INSERT INTO ${dbName}.employee SET first_name='SibC2', last_name='Test', age=35, sex='man', income=23405`,
    );
    await q(connection2, 'COMMIT;');

    const err = await q(connection1, 'ROLLBACK;').catch((e) => e);
    expect(err).toBeInstanceOf(ParallelTransactionConflictError);

    await q(connection1, 'COMMIT;');
    const result = await q<{ first_name: string }[]>(
      connection1,
      `SELECT first_name FROM ${dbName}.employee WHERE first_name LIKE 'SibC%'`,
    );
    expect(result.map((row) => row.first_name).sort()).toEqual(['SibC1', 'SibC2']);
    connection1.end();
    connection2.end();
  });

  it('works when connection methods are called without callback', async () => {
    const connection = mysql.createConnection(mysqlConfig);
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await expect((connection.beginTransaction as unknown as () => Promise<void>)()).resolves.toBeUndefined();
    await q(connection, 'SELECT 1');
    connection.commit();
    await q(connection, 'SELECT 2');

    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
    connection.end();
  });

  it('empty transaction: commit and rollback do not issue savepoint SQL', async () => {
    const queries: unknown[] = [];
    ({ rollback } = await startTransaction({ onQuery: (q) => queries.push(q) }));
    const connection = mysql.createConnection(mysqlConfig);
    const begin = () =>
      new Promise<void>((resolve, reject) => connection.beginTransaction((err) => (err ? reject(err) : resolve())));
    const commit = () =>
      new Promise<void>((resolve, reject) => connection.commit((err) => (err ? reject(err) : resolve())));
    const rollbackTrx = () =>
      new Promise<void>((resolve, reject) => connection.rollback((err) => (err ? reject(err) : resolve())));

    await begin();
    await expect(commit()).resolves.toBeUndefined();
    await begin();
    await expect(rollbackTrx()).resolves.toBeUndefined();

    expect(queries).toEqual([]);

    connection.end();
  });
});
