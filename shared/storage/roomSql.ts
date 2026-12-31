export type SqlValue = string | number | null | ArrayBuffer;

/** a Durable Object's own, or a file on a self-hosted server */
export interface RoomSql {
	exec<T extends Record<string, SqlValue>>(query: string, ...values: (SqlValue | Uint8Array)[]): { toArray(): T[] };
	/** all of the writes in `work`, or none */
	atomic(work: () => void): void;
}
