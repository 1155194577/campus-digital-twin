declare module "sql.js" {
  export type SqlValue = number | string | Uint8Array | null;

  export type QueryExecResult = {
    columns: string[];
    values: SqlValue[][];
  };

  export type Statement = {
    bind(values?: SqlValue[]): boolean;
    run(values?: SqlValue[]): void;
    step(): boolean;
    get(): SqlValue[];
    getColumnNames(): string[];
    free(): boolean;
    reset(): void;
  };

  export type Database = {
    run(sql: string, values?: SqlValue[]): Database;
    exec(sql: string, values?: SqlValue[]): QueryExecResult[];
    prepare(sql: string): Statement;
    close(): void;
  };

  export type SqlJsStatic = {
    Database: new (data?: Uint8Array | Buffer | null) => Database;
  };

  export default function initSqlJs(config?: {
    locateFile?: (file: string, prefix?: string) => string;
  }): Promise<SqlJsStatic>;
}
