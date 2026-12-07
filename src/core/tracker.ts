import { ParallelTransactionConflictError } from './errors';

type TrxRecord = { savepointSeq: number; lastSeq: number };

// Savepoint bookkeeping of parallel fake transactions: detects a rollback that would
// silently lose queries of another transaction executed after its savepoint.
export class TrxTracker {
  private counterSavepointId = 1;
  private querySeq = 0;
  private readonly openTrx = new Map<number, TrxRecord>();

  nextSavepointId(): number {
    return this.counterSavepointId++;
  }

  countQuery() {
    this.querySeq++;
  }

  newTrxRecord(): TrxRecord {
    return { savepointSeq: -1, lastSeq: -1 };
  }

  markSavepoint(record: TrxRecord, savepointId: number) {
    record.savepointSeq = record.lastSeq = this.querySeq;
    this.openTrx.set(savepointId, record);
  }

  touchTrx(record: TrxRecord) {
    record.lastSeq = this.querySeq;
  }

  rollbackConflict(savepointId: number, record: TrxRecord): ParallelTransactionConflictError | undefined {
    if (record.savepointSeq < 0) {
      return undefined;
    }
    for (const [id, other] of this.openTrx) {
      if (id !== savepointId && other.lastSeq > record.savepointSeq) {
        return new ParallelTransactionConflictError(savepointId, id);
      }
    }
    return undefined;
  }

  deleteSavepoint(savepointId: number) {
    this.openTrx.delete(savepointId);
  }

  clear() {
    this.openTrx.clear();
  }
}
