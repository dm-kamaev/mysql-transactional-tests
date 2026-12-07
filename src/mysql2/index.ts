import mysql from 'mysql2';
import { createPatch } from '../core/patch';
import { IsolationLevel } from '../core/lib';

export { MySQLTransactionTestError, ParallelTransactionConflictError } from '../core/errors';

const patch = createPatch(mysql);

export const startTransaction: (opts?: {
  isolationLevel?: IsolationLevel;
  onQuery?: (input: string | mysql.QueryOptions) => void;
}) => Promise<{ rollback: () => Promise<void> }> = patch.startTransaction;

export const unPatch: () => Promise<void> = patch.unPatch;

export const setDebug: (debugMode: boolean) => void = patch.setDebug;
