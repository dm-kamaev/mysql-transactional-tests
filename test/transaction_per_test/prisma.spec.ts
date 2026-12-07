import { startTransaction, unPatch } from '../../src/prisma';
import prismaClient from '../client/prisma_client';
import Mysql2Client from '../client/mysql2_client';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mysqlConfig = require('../mysql.config.json');

const prisma = prismaClient(mysqlConfig);
const rawClient = new Mysql2Client(mysqlConfig);

describe('[prisma]: transaction per test', () => {
  let rollback: () => Promise<void>;

  beforeEach(async () => {
    ({ rollback } = await startTransaction());
  });

  afterEach(async () => {
    await rollback();
  });

  afterAll(async () => {
    rawClient.close();
    await prisma.$disconnect();
    unPatch();
  });

  it('insert', async () => {
    await prisma.employee.create({
      data: { first_name: 'John', last_name: 'Brown', age: 35, sex: 'man', income: 23405 },
    });
    const result = await prisma.employee.findMany();
    expect(result).toHaveLength(4);
  });

  it('previous insert was rolled back', async () => {
    const result = await prisma.employee.findMany();
    expect(result).toHaveLength(3);
  });

  it('mixed prisma and raw mysql2 share one transaction', async () => {
    await prisma.employee.create({
      data: { first_name: 'Prisma', last_name: 'Test', age: 1, sex: 'man', income: 1 },
    });
    const raw = await rawClient.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${mysqlConfig.database}.employee`);
    expect(Number(raw[0].n)).toBe(4);

    await rawClient.query(
      `INSERT INTO ${mysqlConfig.database}.employee SET first_name='Raw', last_name='Test', age=2, sex='woman', income=2`,
    );
    const result = await prisma.employee.findMany();
    expect(result).toHaveLength(5);
    const rawSeen = await prisma.employee.findMany({ where: { first_name: 'Raw' } });
    expect(rawSeen).toHaveLength(1);
  });
});
