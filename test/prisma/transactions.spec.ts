import { startTransaction, unPatch } from '../../src/prisma';
import { createConnection as createOutsiderConnection } from 'mysql2/promise';
import prismaClient from '../client/prisma_client';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mysqlConfig = require('../mysql.config.json');

const prisma = prismaClient(mysqlConfig);

describe('[prisma]: transactions', () => {
  let rollback: () => Promise<void>;

  beforeEach(async () => {
    ({ rollback } = await startTransaction());
  });

  afterEach(async () => {
    await rollback();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    unPatch();
  });

  it('$transaction: commit', async () => {
    await prisma.$transaction(async (tx) => {
      await tx.employee.create({
        data: { first_name: 'John', last_name: 'Brown', age: 35, sex: 'man', income: 23405 },
      });
    });
    const result = await prisma.employee.findMany();
    expect(result).toHaveLength(4);
  });

  it('$transaction: rollback on throw', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.employee.create({
          data: { first_name: 'John', last_name: 'Brown', age: 35, sex: 'man', income: 23405 },
        });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const result = await prisma.employee.findMany();
    expect(result).toHaveLength(3);
  });

  it('$transaction: nested savepoints', async () => {
    await prisma.$transaction(async (tx) => {
      await tx.employee.create({
        data: { first_name: 'Outer', last_name: 'Test', age: 1, sex: 'man', income: 1 },
      });
      await expect(
        tx.$transaction(async () => {
          await tx.employee.create({
            data: { first_name: 'Inner', last_name: 'Test', age: 2, sex: 'man', income: 2 },
          });
          throw new Error('inner boom');
        }),
      ).rejects.toThrow('inner boom');
    });
    const result = await prisma.employee.findMany();
    expect(result).toHaveLength(4);
    const inner = await prisma.employee.findMany({ where: { first_name: 'Inner' } });
    expect(inner).toHaveLength(0);
  });

  it('$transaction: sequential transactions', async () => {
    await prisma.$transaction(async (tx) => {
      await tx.employee.create({ data: { first_name: 'First', last_name: 'Test', age: 1, sex: 'man', income: 1 } });
    });
    await prisma.$transaction(async (tx) => {
      await tx.employee.create({ data: { first_name: 'Second', last_name: 'Test', age: 2, sex: 'man', income: 2 } });
    });
    const result = await prisma.employee.findMany();
    expect(result).toHaveLength(5);
  });

  it('$transaction: empty transaction (no queries)', async () => {
    await prisma.$transaction(async () => undefined);
    const result = await prisma.employee.findMany();
    expect(result).toHaveLength(3);
  });

  it('isolation level is applied to the global transaction', async () => {
    await rollback();
    ({ rollback } = await startTransaction({ isolationLevel: 'READ COMMITTED' }));
    // opens the global transaction at the requested isolation level
    await prisma.typesDemo.count();
    // mysql2/promise is not patched, so these run in their own session outside the test transaction
    // (and commit for real — the test cleans up itself, and types_demo is used precisely because no
    // other suite counts rows in it); under READ COMMITTED the insert must become visible inside
    // the open transaction
    const outsider = await createOutsiderConnection(mysqlConfig);
    try {
      await outsider.query(`DELETE FROM ${mysqlConfig.database}.types_demo`);
      await outsider.query(
        `INSERT INTO ${mysqlConfig.database}.types_demo SET dec_col=1, dt_col='2024-01-01 00:00:00', d_col='2024-01-01', t_col='00:00:00', bool_col=0`,
      );
      const result = await prisma.typesDemo.findMany();
      expect(result).toHaveLength(1);
    } finally {
      await outsider.query(`DELETE FROM ${mysqlConfig.database}.types_demo`);
      await outsider.end();
    }
  });
});
