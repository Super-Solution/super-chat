// pgvector reference adapter.
//
// A `VectorIndex` over one Postgres table with the pgvector extension. No driver dependency: the
// host passes a `query(sql, params)` function, which is what `pg`'s `Pool#query`, `postgres`'s
// `sql.unsafe`, Neon's and Supabase's clients all reduce to. `pgVectorSchema()` returns the DDL
// to run once (in a migration, not at request time). Server-side only: never ship database
// credentials to a browser.

import { DEFAULT_VECTOR_NAMESPACE, type VectorIndex, type VectorMatch, type VectorRecord } from "./vector.js";

/** `pg`-shaped: resolves to an object with `rows`. */
export type PgQuery = (sql: string, params: unknown[]) => Promise<{ rows: readonly Record<string, unknown>[] }>;

export type PgVectorIndexOptions = {
  query: PgQuery;
  /** Table name, optionally schema-qualified (`"app.superchat_vectors"`). Default `superchat_vectors`. */
  table?: string;
};

export type PgVectorSchemaOptions = {
  table?: string;
  /** The embedder's vector size, e.g. 1536 for text-embedding-3-small. */
  dimensions: number;
  /** Approximate index: `hnsw` (default), `ivfflat`, or `none` for an exact scan. */
  ann?: "hnsw" | "ivfflat" | "none";
};

const DEFAULT_TABLE = "superchat_vectors";

/** Table names are interpolated into SQL, so only plain identifiers are accepted. */
function tableName(table: string | undefined): string {
  const name = table ?? DEFAULT_TABLE;
  if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/.test(name)) throw new Error(`Not a plain table name: ${JSON.stringify(name)}`);
  return name;
}

/** pgvector's text form of a vector: `[0.1,0.2,...]`. */
export const toPgVector = (vector: readonly number[]): string => `[${vector.map((n) => (Number.isFinite(n) ? n : 0)).join(",")}]`;

/** The DDL for the table `createPgVectorIndex` reads and writes. Run it once. */
export function pgVectorSchema(opts: PgVectorSchemaOptions): string {
  const table = tableName(opts.table);
  const dims = Math.floor(opts.dimensions);
  if (!(dims > 0)) throw new Error("`dimensions` must be a positive integer.");
  const indexName = `${table.replace(/\./g, "_")}_embedding_idx`;
  const ann = opts.ann ?? "hnsw";
  return [
    "CREATE EXTENSION IF NOT EXISTS vector;",
    `CREATE TABLE IF NOT EXISTS ${table} (`,
    "  namespace text NOT NULL,",
    "  id text NOT NULL,",
    "  text text NOT NULL,",
    "  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,",
    `  embedding vector(${dims}) NOT NULL,`,
    "  updated_at timestamptz NOT NULL DEFAULT now(),",
    "  PRIMARY KEY (namespace, id)",
    ");",
    ...(ann === "none"
      ? []
      : [
          `CREATE INDEX IF NOT EXISTS ${indexName} ON ${table} USING ${ann} (embedding vector_cosine_ops)${ann === "ivfflat" ? " WITH (lists = 100)" : ""};`,
        ]),
  ].join("\n");
}

const metaOf = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length ? (value as Record<string, unknown>) : undefined;
};
const rowOf = (row: Record<string, unknown>): Omit<VectorRecord, "vector"> => {
  const metadata = metaOf(row.metadata);
  return { id: String(row.id), text: String(row.text ?? ""), ...(metadata ? { metadata } : {}) };
};

/** A `VectorIndex` over a pgvector table (see `pgVectorSchema`). Cosine distance (`<=>`). */
export function createPgVectorIndex(opts: PgVectorIndexOptions): VectorIndex {
  const table = tableName(opts.table);
  const q = opts.query;
  const ns = (o?: { namespace?: string }) => o?.namespace || DEFAULT_VECTOR_NAMESPACE;
  return {
    async upsert(records, o) {
      const rows = records.filter((r) => r && typeof r.id === "string" && Array.isArray(r.vector));
      if (!rows.length) return;
      const params: unknown[] = [ns(o)];
      const values = rows.map((r) => {
        params.push(r.id, String(r.text ?? ""), JSON.stringify(r.metadata ?? {}), toPgVector(r.vector));
        const n = params.length;
        return `($1, $${n - 3}, $${n - 2}, $${n - 1}::jsonb, $${n}::vector, now())`;
      });
      await q(
        `INSERT INTO ${table} (namespace, id, text, metadata, embedding, updated_at) VALUES ${values.join(", ")} ` +
          "ON CONFLICT (namespace, id) DO UPDATE SET text = EXCLUDED.text, metadata = EXCLUDED.metadata, embedding = EXCLUDED.embedding, updated_at = EXCLUDED.updated_at",
        params,
      );
    },
    async query(vector, o = {}) {
      const limit = Math.max(1, Math.floor(o.limit ?? 5));
      const { rows } = await q(
        `SELECT id, text, metadata, 1 - (embedding <=> $2::vector) AS score FROM ${table} WHERE namespace = $1 ORDER BY embedding <=> $2::vector LIMIT $3`,
        [ns(o), toPgVector(vector), limit],
      );
      const min = o.minScore ?? -Infinity;
      return rows
        .map((row): VectorMatch => ({ ...rowOf(row), score: Number(row.score) }))
        .filter((m) => Number.isFinite(m.score) && m.score >= min);
    },
    async remove(ids, o) {
      if (!ids.length) return;
      await q(`DELETE FROM ${table} WHERE namespace = $1 AND id = ANY($2::text[])`, [ns(o), [...ids]]);
    },
    async get(ids, o) {
      if (!ids.length) return [];
      const { rows } = await q(`SELECT id, text, metadata FROM ${table} WHERE namespace = $1 AND id = ANY($2::text[])`, [ns(o), [...ids]]);
      return rows.map(rowOf);
    },
    async clear(o) {
      await q(`DELETE FROM ${table} WHERE namespace = $1`, [ns(o)]);
    },
  };
}
