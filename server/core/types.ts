export interface QueryResult<T = any> {
  rows: T[];
  rowCount: number;
}

export interface Db {
  kind: 'pg' | 'pglite';
  query<T = any>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
}

export type AuthMode = 'supabase' | 'local';

export interface AuthContext {
  userId: string;
  email: string;
  fullName: string;
  roles: string[];
  roleIds: string[];
  permissions: string[];
  isClient: boolean;
  clientCompanyIds: string[];
  clientIds: string[];
  mode: AuthMode;
  timezone: string;
}

export interface RequestMeta {
  requestId: string;
  ip?: string;
  userAgent?: string;
}
