import { Array as Arr, Duration, Effect, Option, Schedule } from "effect";

import { SqlClient } from "./client";

/**
 * SQLite Cloud (free tier) ngủ sau ~12 giờ không có truy vấn.
 * Job này gửi 1 truy vấn đọc rất nhẹ mỗi 11 giờ để giữ node luôn thức.
 */
export const KEEP_ALIVE_INTERVAL = Duration.hours(11);

export interface KeepAliveQuery {
  readonly strings: TemplateStringsArray;
  readonly values: ReadonlyArray<unknown>;
}

const sql = (strings: TemplateStringsArray, ...values: ReadonlyArray<unknown>): KeepAliveQuery => ({
  strings,
  values,
});

/** 15 truy vấn chỉ đọc, chi phí gần như bằng 0. `n` là số ngẫu nhiên sinh lúc job chạy. */
export const KEEP_ALIVE_QUERIES: ReadonlyArray<(n: number) => KeepAliveQuery> = [
  (n) => sql`SELECT ${n} AS ping`,
  () => sql`SELECT 1`,
  () => sql`SELECT sqlite_version() AS version`,
  () => sql`SELECT datetime('now') AS now`,
  () => sql`SELECT strftime('%s', 'now') AS epoch`,
  () => sql`SELECT abs(random()) % 1000 AS r`,
  (n) => sql`SELECT ${n} * 2 AS doubled`,
  (n) => sql`SELECT hex(${String(n)}) AS hex`,
  (n) => sql`SELECT length(${`ping-${String(n)}`}) AS len`,
  () => sql`SELECT count(*) AS tables FROM sqlite_master WHERE type = 'table'`,
  (n) => sql`SELECT name FROM sqlite_master WHERE type = 'table' LIMIT ${(n % 5) + 1}`,
  () => sql`SELECT count(*) AS users FROM lachvid_users`,
  () => sql`SELECT count(*) AS projects FROM lachvid_parent_projects`,
  () => sql`SELECT id FROM lachvid_projects LIMIT 1`,
  (n) => sql`SELECT coalesce(max(${n}, 0), 0) AS m`,
];

/** Chọn 1 truy vấn từ 2 số ngẫu nhiên trong [0, 1): `pick` chọn câu, `seed` làm tham số. */
export const pickKeepAliveQuery = (pick: number, seed: number): KeepAliveQuery => {
  const size = KEEP_ALIVE_QUERIES.length;
  const index = Math.min(size - 1, Math.max(0, Math.floor(pick * size)));
  const n = Math.floor(seed * 1_000_000);
  return Arr.get(KEEP_ALIVE_QUERIES, index).pipe(
    Option.match({ onNone: () => sql`SELECT 1`, onSome: (build) => build(n) }),
  );
};

/** Một lần ping: không bao giờ fail (lỗi chỉ log cảnh báo để job tiếp tục chạy). */
export const keepAliveTick = (random: () => number = Math.random) =>
  Effect.gen(function* () {
    const client = yield* SqlClient;
    if (!client.isCloud) return;
    const query = pickKeepAliveQuery(random(), random());
    yield* client.query(query.strings, ...query.values);
    yield* Effect.logInfo(`[sql-keep-alive] ping ok: ${query.strings.join("?")}`);
  }).pipe(
    Effect.tapError((err) => Effect.logWarning(`[sql-keep-alive] ping failed: ${err.message}`)),
    Effect.ignore,
  );

/** Chạy 1 lần ngay khi khởi động, sau đó lặp lại mỗi `interval`. */
export const keepAliveJob = (interval: Duration.Input = KEEP_ALIVE_INTERVAL) =>
  keepAliveTick().pipe(Effect.repeat(Schedule.spaced(interval)), Effect.asVoid);
