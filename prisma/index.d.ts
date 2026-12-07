import mysql from 'mysql2';
import { IsolationLevel, SqlDriverAdapterFactory } from './lib';
export { IsolationLevel } from './lib';
export declare const startTransaction: (opts?: {
    isolationLevel?: IsolationLevel;
    onQuery?: (input: string | mysql.QueryOptions) => void;
}) => Promise<{
    rollback(): Promise<void>;
}>;
export declare const unPatch: () => void;
export declare const setDebug: (debugMode: boolean) => void;
export declare const MySQLTransactionTestError: new (message: string) => Error;
export declare const ParallelTransactionConflictError: new (savepointId: number, otherSavepointId: number) => Error;
export declare const ADAPTER_NAME = "mysql-transactional-tests/prisma";
export declare function createPrismaAdapterFactory(config: mysql.PoolOptions): SqlDriverAdapterFactory;
