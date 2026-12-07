import { startTransaction, unPatch } from '../../src/prisma';
import prismaClient from '../client/prisma_client';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mysqlConfig = require('../mysql.config.json');

const prisma = prismaClient(mysqlConfig);

describe('[prisma]: queries', () => {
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

  it('findMany', async () => {
    const result = await prisma.employee.findMany();
    expect(result).toHaveLength(3);
    expect(result[0].first_name).toBe('Ivan');
  });

  it('create', async () => {
    await prisma.employee.create({
      data: { first_name: 'John', last_name: 'Brown', age: 35, sex: 'man', income: 23405 },
    });
    const result = await prisma.employee.findMany();
    expect(result).toHaveLength(4);
  });

  it('update', async () => {
    const result = await prisma.employee.findMany({ where: { first_name: 'Lisa' } });
    expect(result).toHaveLength(1);
    await prisma.employee.update({ where: { id: result[0].id }, data: { age: result[0].age + 1 } });
    const updated = await prisma.employee.findMany({ where: { first_name: 'Lisa' } });
    expect(updated[0].age).toBe(result[0].age + 1);
  });

  it('deleteMany', async () => {
    await prisma.employee.deleteMany();
    const result = await prisma.employee.findMany();
    expect(result).toHaveLength(0);
  });

  it('$queryRaw', async () => {
    const result = await prisma.$queryRaw<
      Array<{ first_name: string }>
    >`SELECT first_name FROM employee WHERE first_name = ${'Ivan'}`;
    expect(result).toHaveLength(1);
    expect(result[0].first_name).toBe('Ivan');
  });

  it('$executeRaw', async () => {
    const affected = await prisma.$executeRaw`UPDATE employee SET age = age WHERE first_name = ${'Ivan'}`;
    expect(affected).toBe(1);
  });

  it('round-trips all column types', async () => {
    await prisma.typesDemo.deleteMany();
    await prisma.typesDemo.create({
      data: {
        dec_col: '123.45',
        dt_col: new Date('2024-05-06T07:08:09.000Z'),
        d_col: new Date('2024-05-06T00:00:00.000Z'),
        t_col: new Date('1970-01-01T10:11:12.000Z'),
        bool_col: true,
        blob_col: Buffer.from([1, 2, 3]),
        json_col: { a: 1, b: 'x' },
      },
    });
    const found = await prisma.typesDemo.findFirstOrThrow({ orderBy: { id: 'desc' } });
    expect(String(found.dec_col)).toBe('123.45');
    expect(found.dt_col.toISOString()).toBe('2024-05-06T07:08:09.000Z');
    expect(new Date(found.d_col).toISOString()).toContain('2024-05-06');
    expect(new Date(found.t_col).toISOString()).toContain('10:11:12');
    expect(found.bool_col).toBe(true);
    expect(Buffer.from(found.blob_col as Uint8Array).equals(Buffer.from([1, 2, 3]))).toBe(true);
    expect(found.json_col).toEqual({ a: 1, b: 'x' });
  });
});
