// Mock Lambda Runtime API. usage: bun spike/mock.ts <port> '<json event>'...  Prints results as JSON lines.
const port = Number(process.argv[2]);
const events = process.argv.slice(3).map((e) => JSON.parse(e));
let i = 0;
const t0 = Date.now();
const server = Bun.serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    const log = (o: object) => console.log(JSON.stringify({ t: Date.now() - t0, ...o }));
    if (p.endsWith("/invocation/next")) {
      if (i >= events.length) { setTimeout(() => process.exit(0), 200); await new Promise(() => {}); }
      const id = `req-${i}`;
      return new Response(JSON.stringify(events[i++]), { headers: { "Lambda-Runtime-Aws-Request-Id": id, "Lambda-Runtime-Deadline-Ms": String(Date.now() + 10000), "Lambda-Runtime-Invoked-Function-Arn": "arn:x" } });
    }
    const chunks: Array<{ t: number; s: string }> = [];
    if (req.body) {
      try {
        for await (const c of req.body as any) chunks.push({ t: Date.now() - t0, s: new TextDecoder().decode(c) });
      } catch (e) { chunks.push({ t: Date.now() - t0, s: "ABORT:" + String(e) }); }
    }
    log({ path: p, mode: req.headers.get("lambda-runtime-function-response-mode"), ct: req.headers.get("content-type"), chunks });
    return new Response("{}", { status: 202 });
  },
});
