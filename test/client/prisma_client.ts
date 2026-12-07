import { PrismaClient } from '../prisma/generated';
import { createPrismaAdapterFactory } from '../../src/prisma';

export default function (config) {
  return new PrismaClient({ adapter: createPrismaAdapterFactory(config) });
}
