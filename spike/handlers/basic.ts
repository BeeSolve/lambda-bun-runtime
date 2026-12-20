export const handler = async (event: any, ctx: any) => {
  if (event.mode === "throw") throw new Error("boom");
  if (event.mode === "wait") {
    ctx.waitUntil(new Promise((r) => setTimeout(r, 300)).then(() => console.log("WAITUNTIL_DONE")));
  }
  if (event.mode === "dyn") {
    const m = await import(event.path);
    return { dyn: m.default ?? Object.keys(m) };
  }
  if (event.mode === "stream") {
    return new ReadableStream({
      async start(c) {
        for (let i = 0; i < 3; i++) { c.enqueue(new TextEncoder().encode(`c${i}\n`)); await Bun.sleep(100); }
        c.close();
      },
    });
  }
  return { ok: true, bun: Bun.version, argv0: process.argv[0], env: process.env.NODE_ENV, mem: process.memoryUsage().rss };
};
