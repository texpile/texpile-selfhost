export interface DbStatement {
	bind(...values: unknown[]): DbStatement;
	first<T>(): Promise<T | null>;
	all<T>(): Promise<{ results: T[] }>;
	run(): Promise<{ meta: { changes: number } }>;
}

/** the part of Cloudflare D1 the servers use */
export interface Db {
	prepare(query: string): DbStatement;
	batch(statements: DbStatement[]): Promise<unknown>;
}
