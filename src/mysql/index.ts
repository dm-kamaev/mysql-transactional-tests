import mysql from 'mysql';
import { createPatch } from '../core/patch';

export { MySQLTransactionTestError, ParallelTransactionConflictError } from '../core/errors';

const patch = createPatch<string | mysql.QueryOptions>(mysql);

export const startTransaction = patch.startTransaction;
export const unPatch = patch.unPatch;
export const setDebug = patch.setDebug;
