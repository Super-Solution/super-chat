// Where a durable run is kept: the run itself, and the log of everything it has said.
//
// `createRunHost` (runs.ts) is written against `RunStore`. Two are here: one in memory (tests, and a single
// process that may lose its runs), and one over two SQL tables through your driver's query function.
//
// The rules a store keeps, which is what makes a log gap-free across restarts:
//   - `append` writes a batch and its checkpoint together or not at all, numbers the events 1, 2, 3, … per run
//     with no holes, and writes nothing for a caller that no longer holds the run.
//   - `claim` hands a run to one owner at a time. Every claim uses a new owner string, so a worker that lost
//     its lease cannot write after another took the run, even one in the same process.
//   - One thread has one unfinished run at a time.

import type { CardAction, Message, RunCheckpoint, RunEvent } from "@supersolutions/super-chat-core";
import type { SqlQuery } from "./memory.js";

/** `waiting`: stopped at a card until the person answers. `done`, `failed` and `cancelled` are final. */
export type RunStatus = "queued" | "running" | "waiting" | "done" | "failed" | "cancelled";

export type FinalRunStatus = "done" | "failed" | "cancelled";

export type NewRun = {
  id: string;
  /** Who the run belongs to. Every read and write from a person is checked against it. */
  subject: string;
  threadId: string;
  /** The history the run answers, the new user message last. Kept, because a resumed run needs the same one. */
  messages: Message[];
  /** Anything of yours that `prepare` needs again. JSON. */
  input?: unknown;
  createdAt: number;
};

export type StoredRun = NewRun & {
  status: RunStatus;
  checkpoint?: RunCheckpoint;
  /** The calls whose cards are waiting on the person. */
  waiting?: string[];
  /** The person's answers so far, in order. */
  answers: CardAction[];
  cancelRequested: boolean;
  /** Times a worker has taken the run, not counting the ones it handed back. */
  attempts: number;
};

export type LoggedRunEvent = { seq: number; event: RunEvent };

export type RunBatch = {
  events: RunEvent[];
  /** The run's newest checkpoint, when it changed. */
  checkpoint?: RunCheckpoint;
  /** Every call now waiting on the person (empty: none), absent when unchanged. */
  waiting?: string[];
};

export type RunStore = {
  /** False when the thread already has an unfinished run. */
  create(run: NewRun): Promise<boolean>;
  get(id: string): Promise<StoredRun | undefined>;
  /** `get` without the history: what a follower polls. */
  head(id: string): Promise<{ subject: string; status: RunStatus } | undefined>;
  /** The thread's unfinished run. */
  active(subject: string, threadId: string): Promise<{ id: string } | undefined>;
  /** Take the oldest unfinished run that nobody holds (never taken, handed back, or its lease ran out). */
  claim(owner: string, now: number, until: number): Promise<StoredRun | undefined>;
  /** Keep the lease. Undefined when `owner` no longer holds the run. */
  beat(id: string, owner: string, until: number): Promise<{ cancelRequested: boolean; answers: CardAction[] } | undefined>;
  /** False, and nothing written, when `owner` no longer holds the run. */
  append(id: string, owner: string, batch: RunBatch): Promise<boolean>;
  /** Append the last events and close the run, together. False when `owner` no longer holds it. */
  finish(id: string, owner: string, status: FinalRunStatus, events: RunEvent[]): Promise<boolean>;
  /** Hand an unfinished run back, to be taken again at once, without counting the attempt. */
  release(id: string, owner: string): Promise<void>;
  /** Events numbered above `after`, in order, at most `limit`. */
  read(id: string, after: number, limit: number): Promise<LoggedRunEvent[]>;
  /** Record an answer. False unless the run is waiting on `callId`, so a second click adds nothing. */
  respond(id: string, callId: string, action: CardAction): Promise<boolean>;
  /** Ask an unfinished run to stop. False when it is unknown or already over. */
  cancel(id: string): Promise<boolean>;
};

const LIVE: readonly RunStatus[] = ["queued", "running", "waiting"];

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Runs kept in this process: they do not survive it. */
export function createMemoryRunStore(): RunStore {
  type Row = StoredRun & { owner?: string; until: number; log: string[] };
  const rows = new Map<string, Row>();
  const held = (id: string, owner: string) => {
    const row = rows.get(id);
    return row && row.owner === owner && LIVE.includes(row.status) ? row : undefined;
  };
  const view = ({ owner: _owner, until: _until, log: _log, ...run }: Row): StoredRun => clone(run);
  const live = (subject: string, threadId: string) =>
    [...rows.values()].find((r) => r.subject === subject && r.threadId === threadId && LIVE.includes(r.status));
  const setWaiting = (row: Row, waiting: string[]) => {
    if (waiting.length) row.waiting = [...waiting];
    else delete row.waiting;
    row.status = waiting.length ? "waiting" : "running";
  };
  const write = (row: Row, batch: RunBatch) => {
    for (const event of batch.events) row.log.push(JSON.stringify(event));
    if (batch.checkpoint) row.checkpoint = clone(batch.checkpoint);
    if (batch.waiting) setWaiting(row, batch.waiting);
  };

  return {
    async create(run) {
      if (live(run.subject, run.threadId)) return false;
      rows.set(run.id, { ...clone(run), status: "queued", answers: [], cancelRequested: false, attempts: 0, until: 0, log: [] });
      return true;
    },
    async get(id) {
      const row = rows.get(id);
      return row && view(row);
    },
    async head(id) {
      const row = rows.get(id);
      return row && { subject: row.subject, status: row.status };
    },
    async active(subject, threadId) {
      const row = live(subject, threadId);
      return row && { id: row.id };
    },
    async claim(owner, now, until) {
      const row = [...rows.values()]
        .filter((r) => LIVE.includes(r.status) && (!r.owner || r.until < now))
        .sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!row) return undefined;
      row.owner = owner;
      row.until = until;
      row.attempts += 1;
      if (row.status === "queued") row.status = "running";
      return view(row);
    },
    async beat(id, owner, until) {
      const row = held(id, owner);
      if (!row) return undefined;
      row.until = until;
      return { cancelRequested: row.cancelRequested, answers: clone(row.answers) };
    },
    async append(id, owner, batch) {
      const row = held(id, owner);
      if (!row) return false;
      write(row, batch);
      return true;
    },
    async finish(id, owner, status, events) {
      const row = held(id, owner);
      if (!row) return false;
      write(row, { events });
      row.status = status;
      delete row.waiting;
      delete row.owner;
      return true;
    },
    async release(id, owner) {
      const row = held(id, owner);
      if (!row) return;
      delete row.owner;
      row.attempts -= 1;
    },
    async read(id, after, limit) {
      const log = rows.get(id)?.log ?? [];
      const from = Math.max(0, after);
      return log.slice(from, from + limit).map((event, i) => ({ seq: from + i + 1, event: JSON.parse(event) as RunEvent }));
    },
    async respond(id, callId, action) {
      const row = rows.get(id);
      if (!row || row.status !== "waiting" || !row.waiting?.includes(callId)) return false;
      row.answers.push(clone({ ...action, callId }));
      setWaiting(row, row.waiting.filter((id) => id !== callId));
      return true;
    },
    async cancel(id) {
      const row = rows.get(id);
      if (!row || !LIVE.includes(row.status)) return false;
      row.cancelRequested = true;
      return true;
    },
  };
}

// ── SQL ─────────────────────────────────────────────────────────────────────

/**
 * The two tables `createSqlRunStore` uses (`{table}` and `{table}_events`). Postgres. Finished runs stay until you
 * delete them; delete a run's events with it.
 */
export function runSqlSchema(table = "superchat_runs"): string {
  const t = safeTable(table);
  const name = t.replace(/\./g, "_");
  const liveStates = "('queued','running','waiting')";
  return [
    `CREATE TABLE IF NOT EXISTS ${t} (`,
    "  id               text    PRIMARY KEY,",
    "  subject          text    NOT NULL,",
    "  thread_id        text    NOT NULL,",
    "  status           text    NOT NULL,",
    "  messages         text    NOT NULL,",
    "  input            text,",
    "  checkpoint       text,",
    "  waiting_on       text,",
    "  answers          text    NOT NULL DEFAULT '',",
    "  cancel_requested boolean NOT NULL DEFAULT false,",
    "  attempts         integer NOT NULL DEFAULT 0,",
    "  lease_owner      text,",
    "  lease_until      bigint,",
    "  last_seq         bigint  NOT NULL DEFAULT 0,",
    "  created_at       bigint  NOT NULL",
    ");",
    `CREATE UNIQUE INDEX IF NOT EXISTS ${name}_thread ON ${t} (subject, thread_id) WHERE status IN ${liveStates};`,
    `CREATE INDEX IF NOT EXISTS ${name}_queue ON ${t} (created_at) WHERE status IN ${liveStates};`,
    `CREATE TABLE IF NOT EXISTS ${t}_events (`,
    "  run_id text   NOT NULL,",
    "  seq    bigint NOT NULL,",
    "  event  text   NOT NULL,",
    "  PRIMARY KEY (run_id, seq)",
    ");",
  ].join("\n");
}

function safeTable(table: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/.test(table)) throw new Error(`Not a safe table name: "${table}".`);
  return table;
}

// JSON is kept as `text`, so whatever the run produced comes back byte for byte (`jsonb` refuses "\u0000").
// Answers are one JSON object per line: `JSON.stringify` never writes a raw newline. The waiting calls are
// their ids, each between two newlines ("\na\nb\n"), so one is found and removed with plain string functions.

/** A `RunStore` over `runSqlSchema`'s tables, through your driver's query function. Postgres. */
export function createSqlRunStore(options: { query: SqlQuery; table?: string }): RunStore {
  const t = safeTable(options.table ?? "superchat_runs");
  const q = options.query;
  const liveStates = "('queued','running','waiting')";
  const columns = "id, subject, thread_id, status, messages, input, checkpoint, waiting_on, answers, cancel_requested, attempts, created_at";
  const answersOf = (text: unknown) => String(text ?? "").split("\n").filter(Boolean).map((line) => JSON.parse(line) as CardAction);
  const stored = (r: Record<string, unknown>): StoredRun => ({
    id: String(r.id),
    subject: String(r.subject),
    threadId: String(r.thread_id),
    status: r.status as RunStatus,
    messages: JSON.parse(String(r.messages)) as Message[],
    ...(r.input == null ? {} : { input: JSON.parse(String(r.input)) as unknown }),
    ...(r.checkpoint == null ? {} : { checkpoint: JSON.parse(String(r.checkpoint)) as RunCheckpoint }),
    ...(r.waiting_on == null ? {} : { waiting: String(r.waiting_on).split("\n").filter(Boolean) }),
    answers: answersOf(r.answers),
    cancelRequested: r.cancel_requested === true,
    attempts: Number(r.attempts),
    createdAt: Number(r.created_at),
  });

  // One statement, so the numbering, the events, the checkpoint and the lease check are one transaction. The row
  // lock the UPDATE takes makes two writers of one run take turns.
  const write = async (id: string, owner: string, batch: RunBatch, final?: FinalRunStatus) => {
    const { rows } = await q(
      `WITH held AS (
         UPDATE ${t} SET
           last_seq = last_seq + $3::int,
           checkpoint = COALESCE($4::text, checkpoint),
           waiting_on = CASE WHEN $5::boolean THEN $6::text ELSE waiting_on END,
           status = COALESCE($7::text, CASE WHEN NOT $5::boolean THEN status WHEN $6::text IS NULL THEN 'running' ELSE 'waiting' END),
           lease_owner = CASE WHEN $7::text IS NULL THEN lease_owner END,
           lease_until = CASE WHEN $7::text IS NULL THEN lease_until END
         WHERE id = $1 AND lease_owner = $2 AND status IN ${liveStates}
         RETURNING id, last_seq
       ), added AS (
         INSERT INTO ${t}_events (run_id, seq, event)
         SELECT held.id, held.last_seq - $3::int + e.ord, e.value
         FROM held, json_array_elements_text($8::json) WITH ORDINALITY AS e(value, ord)
       )
       SELECT id FROM held`,
      [
        id,
        owner,
        batch.events.length,
        batch.checkpoint ? JSON.stringify(batch.checkpoint) : null,
        final !== undefined || batch.waiting !== undefined,
        final === undefined && batch.waiting?.length ? `\n${batch.waiting.join("\n")}\n` : null,
        final ?? null,
        JSON.stringify(batch.events.map((event) => JSON.stringify(event))),
      ],
    );
    return rows.length > 0;
  };

  return {
    async create(run) {
      const { rows } = await q(
        `INSERT INTO ${t} (id, subject, thread_id, status, messages, input, created_at) VALUES ($1, $2, $3, 'queued', $4, $5, $6) ON CONFLICT DO NOTHING RETURNING id`,
        [run.id, run.subject, run.threadId, JSON.stringify(run.messages), run.input === undefined ? null : JSON.stringify(run.input), run.createdAt],
      );
      return rows.length > 0;
    },
    async get(id) {
      const { rows } = await q(`SELECT ${columns} FROM ${t} WHERE id = $1`, [id]);
      return rows[0] ? stored(rows[0]) : undefined;
    },
    async head(id) {
      const { rows } = await q(`SELECT subject, status FROM ${t} WHERE id = $1`, [id]);
      return rows[0] ? { subject: String(rows[0].subject), status: rows[0].status as RunStatus } : undefined;
    },
    async active(subject, threadId) {
      const { rows } = await q(`SELECT id FROM ${t} WHERE subject = $1 AND thread_id = $2 AND status IN ${liveStates}`, [subject, threadId]);
      return rows[0] ? { id: String(rows[0].id) } : undefined;
    },
    async claim(owner, now, until) {
      const { rows } = await q(
        `UPDATE ${t} SET lease_owner = $1, lease_until = $2, attempts = attempts + 1,
           status = CASE WHEN status = 'queued' THEN 'running' ELSE status END
         WHERE id = (
           SELECT id FROM ${t} WHERE status IN ${liveStates} AND (lease_owner IS NULL OR lease_until < $3)
           ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED
         )
         RETURNING ${columns}`,
        [owner, until, now],
      );
      return rows[0] ? stored(rows[0]) : undefined;
    },
    async beat(id, owner, until) {
      const { rows } = await q(
        `UPDATE ${t} SET lease_until = $3 WHERE id = $1 AND lease_owner = $2 AND status IN ${liveStates} RETURNING cancel_requested, answers`,
        [id, owner, until],
      );
      return rows[0] ? { cancelRequested: rows[0].cancel_requested === true, answers: answersOf(rows[0].answers) } : undefined;
    },
    append: (id, owner, batch) => write(id, owner, batch),
    finish: (id, owner, status, events) => write(id, owner, { events }, status),
    async release(id, owner) {
      await q(`UPDATE ${t} SET lease_owner = NULL, lease_until = NULL, attempts = attempts - 1 WHERE id = $1 AND lease_owner = $2`, [id, owner]);
    },
    async read(id, after, limit) {
      const { rows } = await q(`SELECT seq, event FROM ${t}_events WHERE run_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`, [id, Math.max(0, after), limit]);
      return rows.map((r) => ({ seq: Number(r.seq), event: JSON.parse(String(r.event)) as RunEvent }));
    },
    async respond(id, callId, action) {
      const { rows } = await q(
        `UPDATE ${t} SET answers = answers || $3::text,
           waiting_on = NULLIF(replace(waiting_on, chr(10) || $2::text || chr(10), chr(10)), chr(10)),
           status = CASE WHEN replace(waiting_on, chr(10) || $2::text || chr(10), chr(10)) = chr(10) THEN 'running' ELSE status END
         WHERE id = $1 AND status = 'waiting' AND strpos(waiting_on, chr(10) || $2::text || chr(10)) > 0
         RETURNING id`,
        [id, callId, `${JSON.stringify({ ...action, callId })}\n`],
      );
      return rows.length > 0;
    },
    async cancel(id) {
      const { rows } = await q(`UPDATE ${t} SET cancel_requested = true WHERE id = $1 AND status IN ${liveStates} RETURNING id`, [id]);
      return rows.length > 0;
    },
  };
}
