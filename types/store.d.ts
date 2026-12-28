import type { Store } from './index.js';
export declare function memoryStore(): Store;
export declare function sqliteStore(path?: string): Store;
export declare function postgresStore(opts: { pool: any; schema?: boolean }): Promise<Store>;
export declare const SCHEMA_SQLITE: string;
export declare const SCHEMA_POSTGRES: string;
