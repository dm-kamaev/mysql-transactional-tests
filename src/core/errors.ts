export class MySQLTransactionTestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MySQLTransactionTestError';
  }
}

export class ParallelTransactionConflictError extends MySQLTransactionTestError {
  constructor(savepointId: number, otherSavepointId: number | null) {
    super(
      otherSavepointId === null
        ? `Cannot rollback transaction of SAVEPOINT sp_${savepointId}: query outside of parallel transactions ` +
            'was executed after it and would be lost. Queries outside of transactions must not run between the savepoint and the rollback'
        : `Cannot rollback transaction of SAVEPOINT sp_${savepointId}: query of another parallel transaction (SAVEPOINT sp_${otherSavepointId}) ` +
            'was executed after it and would be lost. Queries of parallel transactions must not interleave',
    );
    this.name = 'ParallelTransactionConflictError';
  }
}
