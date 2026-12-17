import { Duration, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { PersistenceError } from "../../errors";
import { SqlClient, type SqlClientValue } from "../client";
import {
  KEEP_ALIVE_INTERVAL,
  KEEP_ALIVE_QUERIES,
  keepAliveJob,
  keepAliveTick,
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
  it("has 15 read-only queries and an 11 hour interval", () => {
    expect(KEEP_ALIVE_QUERIES).toHaveLength(15);
    expect(Duration.toHours(KEEP_ALIVE_INTERVAL)).toBe(11);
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

  it("pings once on start and then every interval", async () => {
    const query = vi.fn(() => Effect.succeed([]));
    const program = Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(keepAliveJob());
      yield* TestClock.adjust("1 minute");
      expect(query).toHaveBeenCalledTimes(1);
      yield* TestClock.adjust("11 hours");
      expect(query).toHaveBeenCalledTimes(2);
      yield* TestClock.adjust("22 hours");
      expect(query).toHaveBeenCalledTimes(4);
      yield* Fiber.interrupt(fiber);
    });

    await Effect.runPromise(
      program.pipe(Effect.provide(Layer.merge(makeClient(query), TestClock.layer()))),
    );
  });
});
