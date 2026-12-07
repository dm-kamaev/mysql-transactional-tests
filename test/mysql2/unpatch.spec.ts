import { unPatch } from '../../src/mysql2';
import mysql from 'mysql2';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mysqlConfig = require('../mysql.config.json');

describe('[mysql2]: unPatch', () => {
  it('each pool keeps serving its own connections after unPatch', async () => {
    const pool1 = mysql.createPool(mysqlConfig);
    const pool2 = mysql.createPool(mysqlConfig);
    await unPatch();

    const conn = await new Promise<mysql.PoolConnection>((resolve, reject) => {
      pool1.getConnection((err, connection) => (err ? reject(err) : resolve(connection)));
    });

    expect((pool1 as unknown as { _allConnections: { length: number } })._allConnections.length).toBe(1);
    expect((pool2 as unknown as { _allConnections: { length: number } })._allConnections.length).toBe(0);
    conn.release();
    pool1.end();
    pool2.end();
  });
});
