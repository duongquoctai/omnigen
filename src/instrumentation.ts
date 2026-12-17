const KEEP_ALIVE_FLAG = Symbol.for("lachvid.sqlKeepAlive");

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.SQLITE_CLOUD_URL) return;

  // Tránh chạy nhiều job khi dev server hot-reload
  const globalState = globalThis as { [KEEP_ALIVE_FLAG]?: boolean };
  if (globalState[KEEP_ALIVE_FLAG]) return;
  globalState[KEEP_ALIVE_FLAG] = true;

  const [{ appRuntime }, { keepAliveJob }] = await Promise.all([
    import("./platform/runtime"),
    import("./platform/sql/keep-alive"),
  ]);
  appRuntime.runFork(keepAliveJob());
}
