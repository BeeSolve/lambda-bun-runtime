export const handler = (globalThis as any).awslambda.streamifyResponse(async (_e: any, stream: any) => {
  stream = (globalThis as any).awslambda.HttpResponseStream.from(stream, { statusCode: 201, headers: { "x-a": "b" } });
  for (let i = 0; i < 3; i++) { stream.write(`s${i}\n`); await Bun.sleep(100); }
  stream.end();
});
