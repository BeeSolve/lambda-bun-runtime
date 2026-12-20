export const handler = (globalThis as any).awslambda.streamifyResponse(async (event: any, stream: any) => {
  stream = (globalThis as any).awslambda.HttpResponseStream.from(stream, {
    statusCode: 201, headers: { "content-type": "text/plain", "x-spike": "yes" },
  });
  for (let i = 0; i < 3; i++) { stream.write(`s${i} t=${Date.now()}\n`); await Bun.sleep(300); }
  stream.end();
});
