// Injection tokens. Explicit tokens keep DI working without relying on type metadata.
export const CONFIG = Symbol('CONFIG');
export const DB = Symbol('DB');
export const PG_POOL = Symbol('PG_POOL');
