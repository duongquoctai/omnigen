import { Duration, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { PersistenceError } from "../../errors";
import { SqlClient, type SqlClientValue } from "../client";
import {
  KEEP_ALIVE_MAX_DELAY,
  KEEP_ALIVE_MIN_DELAY,
  KEEP_ALIVE_QUERIES,
  keepAliveJob,
  keepAliveTick,
  nextKeepAliveDelay,
  pickKeepAliveQuery,
} from "../keep-alive";

const toSql = (strings: TemplateStringsArray): string => strings.join("?");

const makeClient = (query: SqlClientValue["query"], isCloud = true): Layer.Layer<SqlClient> =>
  Layer.succeed(SqlClient, {
    isCloud,
    query,
    execute: () => Effect.void,
  });

describe("platform/sql/keep-alive", () => {
  it("has 15 read-only queries and a 9–11 hour delay window", () => {
    expect(KEEP_ALIVE_QUERIES).toHaveLength(15);
    expect(Duration.toHours(KEEP_ALIVE_MIN_DELAY)).toBe(9);
    expect(Duration.toHours(KEEP_ALIVE_MAX_DELAY)).toBe(11);
    for (const build of KEEP_ALIVE_QUERIES) {
      expect(toSql(build(42).strings).trimStart()).toMatch(/^SELECT /);
    }
  });

  it("always picks a valid query for any random input", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (pick, seed) => {
          const query = pickKeepAliveQuery(pick, seed);
          expect(toSql(query.strings)).toMatch(/^SELECT /);
          expect(query.strings.length).toBe(query.values.length + 1);
        },
      ),
    );
  });

  it("covers first and last queries and injects the random seed", () => {
    const first = pickKeepAliveQuery(0, 0.5);
    expect(toSql(first.strings)).toBe("SELECT ? AS ping");
    expect(first.values).toEqual([500_000]);

    const last = pickKeepAliveQuery(0.9999, 0);
    expect(toSql(last.strings)).toContain("coalesce");
  });

  it("runs the picked query against SqlClient", async () => {
    const query = vi.fn<SqlClientValue["query"]>(() => Effect.succeed([]));
    const random = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(0.000_123);

    await Effect.runPromise(keepAliveTick(random).pipe(Effect.provide(makeClient(query))));

    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[1]).toBe(123);
  });

  it("skips when not connected to SQLite Cloud", async () => {
    const query = vi.fn(() => Effect.succeed([]));
    await Effect.runPromise(keepAliveTick().pipe(Effect.provide(makeClient(query, false))));
    expect(query).not.toHaveBeenCalled();
  });

  it("swallows query errors so the job keeps running", async () => {
    const query = vi.fn(() => Effect.fail(new PersistenceError({ message: "sleeping" })));
    const exit = await Effect.runPromiseExit(
      keepAliveTick().pipe(Effect.provide(makeClient(query))),
    );
    expect(exit._tag).toBe("Success");
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("always waits between 9 and 11 hours, in whole minutes", () => {
    fc.assert(
      fc.property(fc.double({ min: -1, max: 2, noNaN: true }), (r) => {
        const minutes = Duration.toMinutes(nextKeepAliveDelay(r));
        expect(Number.isInteger(minutes)).toBe(true);
        expect(minutes).toBeGreaterThanOrEqual(9 * 60);
        expect(minutes).toBeLessThanOrEqual(11 * 60);
      }),
    );
    expect(Duration.toMinutes(nextKeepAliveDelay(0))).toBe(9 * 60);
    expect(Duration.toMinutes(nextKeepAliveDelay(0.125))).toBe(9 * 60 + 15);
    expect(Duration.toMinutes(nextKeepAliveDelay(0.875))).toBe(10 * 60 + 45);
    expect(Duration.toMinutes(nextKeepAliveDelay(0.9999))).toBe(11 * 60);
  });

  it("pings on start, then after a new random 9–11 hour delay each time", async () => {
    const query = vi.fn(() => Effect.succeed([]));
    // Each loop uses 3 numbers: pick query, query seed, next delay.
    // Delays: 0.125 → 9h15m, then 0.875 → 10h45m.
    const sequence = [0, 0, 0.125, 0, 0, 0.875, 0, 0, 0];
    const random = vi.fn(() => sequence.shift() ?? 0);

    const program = Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(keepAliveJob(random));
      yield* TestClock.adjust("1 minute");
      expect(query).toHaveBeenCalledTimes(1);

      yield* TestClock.adjust(Duration.minutes(9 * 60 + 13)); // t = 9h14m
      expect(query).toHaveBeenCalledTimes(1);
      yield* TestClock.adjust("1 minute"); // t = 9h15m
      expect(query).toHaveBeenCalledTimes(2);

      yield* TestClock.adjust(Duration.minutes(10 * 60 + 44)); // 1 minute before next ping
      expect(query).toHaveBeenCalledTimes(2);
      yield* TestClock.adjust("1 minute");
      expect(query).toHaveBeenCalledTimes(3);

      yield* Fiber.interrupt(fiber);
    });

    await Effect.runPromise(
      program.pipe(Effect.provide(Layer.merge(makeClient(query), TestClock.layer()))),
    );
  });
});
