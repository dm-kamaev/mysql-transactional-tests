import {
  startTransaction,
  unPatch,
  ParallelTransactionConflictError,
  MySQLTransactionTestError,
} from '../../src/mysql';
import MySQLClient from '../client/mysql_client';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mysqlConfig = require('../mysql.config.json');

describe('[mysql]: queries with transaction', () => {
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

  // it('insert: two parallel transcation, one commit, one rollback. inverse close', async () => {
  //   const trx1 = await mysqlClient.beginTransaction();
  //   const trx2 = await mysqlClient.beginTransaction();

  //   await trx1.query(`INSERT INTO ${dbName}.employee SET first_name='Test', last_name='Test', age=35, sex='man', income=23405`);
  //   await trx2.query(`INSERT INTO ${dbName}.employee SET first_name='Test2', last_name='Test2', age=45, sex='woman', income=11000`);

  //   await trx1.commit();
  //   await trx2.rollback();

  //   const result = await mysqlClient.query(`SELECT * FROM ${dbName}.employee`);
  //   console.log('select all', result);
  //   expect(result).toHaveLength(4);

  //   const not_found = await mysqlClient.query(`SELECT * FROM ${dbName}.employee WHERE first_name='Test2' LIMIT 1`);
  //   expect(not_found).toHaveLength(0);

  //   await rollback();
  //   unPatchMySQL();

  //   const result2 = await mysqlClient.query(`SELECT * FROM ${dbName}.employee`);
  //   console.log('result 2', result2);
  //   expect(result2).toHaveLength(3);
  //   console.log(result2);
  // });
});
