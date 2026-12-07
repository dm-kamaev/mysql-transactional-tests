export type IsolationLevel = 'REPEATABLE READ' | 'SERIALIZABLE' | 'READ COMMITTED' | 'READ UNCOMMITTED';
export type SqlIsolationLevel = 'READ UNCOMMITTED' | 'READ COMMITTED' | 'REPEATABLE READ' | 'SNAPSHOT' | 'SERIALIZABLE';
export type ArgScalarType = 'string' | 'int' | 'bigint' | 'float' | 'decimal' | 'boolean' | 'enum' | 'uuid' | 'json' | 'datetime' | 'bytes' | 'unknown';
export type Arity = 'scalar' | 'list';
export type ArgType = {
    scalarType: ArgScalarType;
    dbType?: string;
    arity: Arity;
};
export declare const ColumnTypeEnum: {
    readonly Int32: 0;
    readonly Int64: 1;
    readonly Float: 2;
    readonly Double: 3;
    readonly Numeric: 4;
    readonly Boolean: 5;
    readonly Character: 6;
    readonly Text: 7;
    readonly Date: 8;
    readonly Time: 9;
    readonly DateTime: 10;
    readonly Json: 11;
    readonly Enum: 12;
    readonly Bytes: 13;
    readonly Set: 14;
    readonly Uuid: 15;
    readonly Int32Array: 64;
    readonly Int64Array: 65;
    readonly FloatArray: 66;
    readonly DoubleArray: 67;
    readonly NumericArray: 68;
    readonly BooleanArray: 69;
    readonly CharacterArray: 70;
    readonly TextArray: 71;
    readonly DateArray: 72;
    readonly TimeArray: 73;
    readonly DateTimeArray: 74;
    readonly JsonArray: 75;
    readonly EnumArray: 76;
    readonly BytesArray: 77;
    readonly UuidArray: 78;
    readonly UnknownNumber: 128;
};
export type ColumnType = (typeof ColumnTypeEnum)[keyof typeof ColumnTypeEnum];
export type SqlQuery = {
    sql: string;
    args: Array<unknown>;
    argTypes: Array<ArgType>;
};
export type SqlResultSet = {
    columnTypes: Array<ColumnType>;
    columnNames: Array<string>;
    rows: Array<Array<unknown>>;
    lastInsertId?: string;
};
export type TransactionOptions = {
    usePhantomQuery: boolean;
};
export type ConnectionInfo = {
    schemaName?: string;
    maxBindValues?: number;
    supportsRelationJoins: boolean;
};
export interface SqlQueryable {
    queryRaw(query: SqlQuery): Promise<SqlResultSet>;
    executeRaw(query: SqlQuery): Promise<number>;
}
export interface SqlTransaction extends SqlQueryable {
    readonly provider: 'mysql';
    readonly adapterName: string;
    readonly options: TransactionOptions;
    commit(): Promise<void>;
    rollback(): Promise<void>;
    createSavepoint?(name: string): Promise<void>;
    rollbackToSavepoint?(name: string): Promise<void>;
    releaseSavepoint?(name: string): Promise<void>;
}
export interface SqlDriverAdapter extends SqlQueryable {
    readonly provider: 'mysql';
    readonly adapterName: string;
    executeScript(script: string): Promise<void>;
    startTransaction(isolationLevel?: SqlIsolationLevel): Promise<SqlTransaction>;
    getConnectionInfo?(): ConnectionInfo;
    dispose(): Promise<void>;
}
export interface SqlDriverAdapterFactory {
    readonly provider: 'mysql';
    readonly adapterName: string;
    connect(): Promise<SqlDriverAdapter>;
}
export type MappedError = {
    kind: 'UnsupportedNativeDataType';
    type: string;
} | {
    kind: 'InvalidIsolationLevel';
    level: string;
} | {
    kind: 'LengthMismatch';
    column?: string;
} | {
    kind: 'UniqueConstraintViolation';
    constraint?: {
        fields: string[];
    } | {
        index: string;
    } | {
        foreignKey: object;
    };
    table?: string;
} | {
    kind: 'NullConstraintViolation';
    constraint?: {
        fields: string[];
    } | {
        index: string;
    } | {
        foreignKey: object;
    };
} | {
    kind: 'ForeignKeyConstraintViolation';
    constraint?: {
        fields: string[];
    } | {
        index: string;
    } | {
        foreignKey: object;
    };
} | {
    kind: 'ValueOutOfRange';
    cause?: string;
} | {
    kind: 'TableDoesNotExist';
    table?: string;
} | {
    kind: 'ColumnNotFound';
    column?: string;
} | {
    kind: 'DatabaseDoesNotExist';
    db?: string;
} | {
    kind: 'DatabaseAlreadyExists';
    db?: string;
} | {
    kind: 'DatabaseAccessDenied';
    db?: string;
} | {
    kind: 'AuthenticationFailed';
    user?: string;
} | {
    kind: 'MissingFullTextSearchIndex';
} | {
    kind: 'TransactionWriteConflict';
} | {
    kind: 'TooManyConnections';
    cause?: string;
} | {
    kind: 'mysql';
    code: number;
    message: string;
    state: string;
    cause?: string;
};
export declare class DriverAdapterError extends Error {
    name: string;
    cause: MappedError;
    constructor(payload: MappedError);
}
export type Mysql2Field = {
    name: string;
    type: number;
    flags: number;
    characterSet: number;
};
export declare function mapColumnType(field: Mysql2Field): ColumnType;
export declare function mapArg(arg: unknown, argType: ArgType): unknown;
export declare function mapRow(row: Array<unknown>, fields: Mysql2Field[]): Array<unknown>;
export declare const typeCast: (field: {
    type: number;
    string(): string;
    buffer(): Buffer;
}, next: () => unknown) => unknown;
type Mysql2Error = {
    errno?: number;
    sqlMessage?: string | null;
    sqlState?: string | null;
    cause?: {
        message?: string;
    };
};
export declare function isMysql2Error(error: unknown): error is Mysql2Error;
export declare function convertDriverError(error: unknown): MappedError & {
    originalCode?: string;
    originalMessage?: string;
};
export {};
