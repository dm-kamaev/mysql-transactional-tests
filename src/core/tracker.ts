import { ParallelTransactionConflictError } from './errors';

type TrxRecord = { savepointSeq: number; lastSeq: number; closed: boolean };

// Savepoint bookkeeping of parallel fake transactions: detects a rollback that would
// silently lose queries of another transaction or of plain queries executed after its savepoint.
export class TrxTracker {
  private counterSavepointId = 1;
  private querySeq = 0;
  private plainWorkSeq = -1;
  // savepoint records whose work is still live (open transactions and committed ones)
  private readonly savepoints = new Map<number, TrxRecord>();

  nextSavepointId(): number {
    return this.counterSavepointId++;
  }

  countQuery() {
    this.querySeq++;
  }

  newTrxRecord(): TrxRecord {
    return { savepointSeq: -1, lastSeq: -1, closed: false };
  }

  markSavepoint(record: TrxRecord, savepointId: number) {
    record.savepointSeq = record.lastSeq = this.querySeq;
    this.savepoints.set(savepointId, record);
  }

  // query of the savepoint's record while it is open, plain work once it is closed
  markQuery(record: TrxRecord) {
    if (record.closed) {
      this.plainWorkSeq = this.querySeq;
    } else {
      record.lastSeq = this.querySeq;
    }
  }

  markPlainWork() {
    this.plainWorkSeq = this.querySeq;
  }

  rollbackConflict(savepointId: number, record: TrxRecord): ParallelTransactionConflictError | undefined {
    if (record.savepointSeq < 0) {
      return undefined;
    }
    if (this.plainWorkSeq > record.savepointSeq) {
      return new ParallelTransactionConflictError(savepointId, null);
    }
    for (const [id, other] of this.savepoints) {
      if (id !== savepointId && other.lastSeq > record.savepointSeq) {
        return new ParallelTransactionConflictError(savepointId, id);
      }
    }
    return undefined;
  }

  // commit keeps the work live: stay tracked so later rollbacks cannot undo it silently
  closeSavepoint(savepointId: number) {
    const record = this.savepoints.get(savepointId);
    if (record) {
      record.closed = true;
    }
  }

  // rollback undoes the work: stop tracking it
  deleteSavepoint(savepointId: number) {
    this.closeSavepoint(savepointId);
    this.savepoints.delete(savepointId);
  }

  clear() {
    this.savepoints.clear();
    this.plainWorkSeq = -1;
  }
}
