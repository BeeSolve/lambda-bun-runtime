# Lambda bun runtime

A custom [Bun](https://bun.sh) runtime for AWS Lambda with CDK constructs for easy deployment.

> [!NOTE]
> **v4 runs on a Lambda customer-managed runtime and no longer ships the layer zip in the npm package.** `BunFunction` uses a Bun runtime that BeeSolve publishes for each release in `eu-north-1`, `eu-central-1`, `eu-west-1`, `us-east-1` and `us-west-2`. It needs `aws-cdk-lib` 2.278.0 or newer. For other regions, [publish your own runtime](docs/how-to/custom-runtime.md) or [use a layer](docs/how-to/custom-layer.md) with `BunFunctionWithLayer`. v3 is the last version that works in every region without extra steps. v3 was ESM-only and no longer a jsii package, see [ADR: Drop jsii](docs/adr-drop-jsii.md). The reasoning for v4 is in [ADR: Public artifacts](docs/adr-public-artifacts.md).

Current bun version: [1.5.0](https://bun.sh/blog/bun-v1.5.0)

## Installation

```bash
npm i @beesolve/lambda-bun-runtime
```

## Quick Start

`BunFunction` runs your handler on the Bun [customer-managed runtime](https://docs.aws.amazon.com/lambda/) that BeeSolve publishes. No layer is involved.

```ts
import { BunFunction } from "@beesolve/lambda-bun-runtime";
import { Duration } from "aws-cdk-lib";

const apiHandler = new BunFunction(this, "ApiHandler", {
  entrypoint: `${__dirname}/api.ts`,
  memorySize: 1024,
  timeout: Duration.seconds(10),
  environment: {
    STAGE: "prod",
  },
});
```

The stack needs a concrete region (`env: { region: "eu-central-1" }`), because the published runtime is looked up by region. It requires `aws-cdk-lib` 2.278.0 or newer. The default alias is `<major>.<minor>` of the Bun version this package was built for, so Bun patch releases reach your function on its next cold start without a redeploy. To use a runtime you published yourself, or another alias, set `bunRuntime`:

```ts
new BunFunction(this, "ApiHandler", {
  entrypoint: `${__dirname}/api.ts`,
  bunRuntime: {
    runtimeArn: "arn:aws:lambda:eu-west-3:123456789012:runtime/bun",
    runtimeAlias: "latest",
  },
});
```

Where the customer-managed runtime is not an option, `BunFunctionWithLayer` runs Bun from a layer (`BunLambdaLayer`) on `provided.al2023`. See [Use a layer instead of the runtime](./docs/how-to/custom-layer.md).

`BunFunction` accepts `.ts` and `.js` entrypoints. TypeScript files are built with Bun automatically during CDK synth. JavaScript files are used as-is.

Since Bun 1.5, `bun build` runs in production mode by default, so `process.env.NODE_ENV` is inlined as `"production"` in built TypeScript entrypoints. To change this, pass extra `bun build` arguments with `buildArgs`, for example `buildArgs: ["--development"]`.

By default, the Lambda handler string is derived as `<filename>.handler`. Override with the `exportName` prop.

## Handler Signature

Handlers use the standard Node.js-style `(event, context) => response` signature — the same pattern used by all official AWS Lambda runtimes:

```ts
// api.ts
export const handler = async (event: unknown, context: unknown) => {
  return {
    statusCode: 200,
    body: JSON.stringify({ message: "Hello from Bun!" }),
  };
};
```

This is a deliberate design choice. See [Why raw events?](#why-raw-events) below.

### HTTP API v2 (Function URL or HTTP API Gateway)

Install `@types/aws-lambda` for typed event and result shapes:

```bash
npm i -D @types/aws-lambda
```

```ts
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  const name = event.queryStringParameters?.name ?? "world";
  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: `Hello, ${name}!` }),
  };
};
```

Set-Cookie headers use the top-level `cookies` array in v2 responses:

```ts
return {
  statusCode: 200,
  cookies: ["session=abc123; Path=/; HttpOnly; SameSite=Lax"],
  body: "ok",
};
```

### REST API (v1)

```ts
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const name = event.queryStringParameters?.name ?? "world";
  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: `Hello, ${name}!` }),
  };
};
```

### Other triggers (SQS, S3, EventBridge, …)

The same `(event, context)` pattern works for any Lambda trigger. Import the matching type from `@types/aws-lambda`:

```ts
import type { SQSEvent, SQSBatchResponse } from "aws-lambda";

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const failures = [];
  for (const record of event.Records) {
    // process record...
  }
  return { batchItemFailures: failures };
};
```

### Background work with waitUntil

Call `context.waitUntil(promise)` (or `awslambda.waitUntil(promise)`) to let work finish after the response is sent. The runtime waits for it before asking Lambda for the next invocation, up to the deadline minus `BUN_LAMBDA_WAIT_UNTIL_MARGIN_MS` (default 1000). Work that is neither awaited nor registered is still frozen by Lambda. See [the how-to](./docs/how-to/wait-until.md).

### Response Streaming

Return a `ReadableStream<Uint8Array>` or any `AsyncIterable<Uint8Array | string>` (including async generators) to stream the response. The runtime detects the return type automatically and sends it using HTTP chunked transfer encoding with the `Lambda-Runtime-Function-Response-Mode: streaming` header — no wrapper or import required.

**Async generator (simplest):**

```ts
export async function* handler() {
  yield "chunk one\n";
  yield "chunk two\n";
  yield "chunk three\n";
}
```

**`ReadableStream`:**

```ts
export const handler = async () => {
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();

  (async () => {
    await writer.write(encoder.encode("chunk one\n"));
    await writer.write(encoder.encode("chunk two\n"));
    await writer.close();
  })();

  return readable;
};
```

Invoke streaming functions using the AWS SDK's `InvokeWithResponseStream` API, or expose them via a Function URL with `invokeMode: InvokeMode.RESPONSE_STREAM`.

#### Status code and headers on Function URLs

The runtime defines the `awslambda` global of the Node.js managed runtime (`awslambda.streamifyResponse` and `awslambda.HttpResponseStream.from`), so code written for it runs unchanged. [`asResponseStreamHandler`](#response-streaming-1) from `@beesolve/lambda-fetch-api` works, or use the global directly:

```ts
export const handler = awslambda.streamifyResponse(async (event, responseStream) => {
  const stream = awslambda.HttpResponseStream.from(responseStream, {
    statusCode: 201,
    headers: { "content-type": "text/plain", "x-custom": "value" },
  });
  stream.write("hello ");
  stream.end("world");
});
```

Without `HttpResponseStream.from` the stream is posted as plain bytes. If the handler throws before the first write, the error is reported normally. If it throws after streaming started, the request is aborted, because Bun's `fetch` cannot send the error trailers.

## Fetch API Support

This runtime passes raw Lambda events directly to your handler. It does **not** convert events to Fetch API `Request`/`Response` objects.

If you want to write handlers using the Fetch API — for example to share code between Bun's native HTTP server and Lambda — use the companion package [`@beesolve/lambda-fetch-api`](https://github.com/BeeSolve/packages/tree/main/packages/lambda-fetch-api).

### Installation

```bash
npm i @beesolve/lambda-fetch-api
```

### HTTP API v2 / Function URL

The recommended pattern exports both a `fetch` function (for local development with `bun run --serve`) and a `handler` function (for Lambda) from the same file:

```ts
import { asHttpV2Handler } from "@beesolve/lambda-fetch-api";

const fetch = async (request: Request): Promise<Response> => {
  return new Response("Hello from Bun!");
};

export const handler = asHttpV2Handler(fetch);

export default { fetch };
```

This dual-export pattern lets you run the same file locally and deploy it to Lambda without changes.

### REST API (v1)

```ts
import { asHttpV1Handler } from "@beesolve/lambda-fetch-api";

const fetch = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  return Response.json({ path: url.pathname });
};

export const handler = asHttpV1Handler(fetch);
export default { fetch };
```

### Response streaming

```ts
import { asResponseStreamHandler } from "@beesolve/lambda-fetch-api";

export const handler = asResponseStreamHandler(async () => {
  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue("chunk one\n");
      controller.enqueue("chunk two\n");
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/plain" } });
});
```

### Accessing the raw AWS event and context

The original event and context are stored per-invocation via `AsyncLocalStorage`. Call the getters from anywhere inside your handler — no need to thread parameters:

```ts
import { asHttpV2Handler, getAwsV2Event, getAwsContext } from "@beesolve/lambda-fetch-api";

export const handler = asHttpV2Handler(async (request) => {
  const event = getAwsV2Event(); // APIGatewayProxyEventV2
  const context = getAwsContext(); // Context

  console.log(event.requestContext.requestId);
  console.log(context.getRemainingTimeInMillis());

  return new Response("ok");
});
```

| Getter            | Returns                                                          |
| ----------------- | ---------------------------------------------------------------- |
| `getAwsEvent()`   | `APIGatewayProxyEvent \| APIGatewayProxyEventV2` — auto-detected |
| `getAwsV1Event()` | `APIGatewayProxyEvent` — throws if event is v2                   |
| `getAwsV2Event()` | `APIGatewayProxyEventV2` — throws if event is v1                 |
| `getAwsContext()` | `Context`                                                        |

All getters throw `NotInHandlerContextError` if called outside a handler invocation.

### Authorizer-aware handlers

For routes protected by a Lambda authorizer, use the narrowed handler variants:

```ts
import {
  asLambdaAuthorizedHttpV2Handler,
  getAwsLambdaAuthorizerContext,
} from "@beesolve/lambda-fetch-api";
import * as v from "valibot";

const AuthSchema = v.object({ userId: v.string(), role: v.string() });

export const handler = asLambdaAuthorizedHttpV2Handler(async (request) => {
  const auth = await getAwsLambdaAuthorizerContext(AuthSchema);
  return Response.json({ user: auth.userId });
});
```

The v1 equivalent is `asCustomAuthorizedHttpV1Handler` / `getAwsCustomAuthorizerContext`. Any [Standard Schema](https://standardschema.dev/)-compatible library (Zod, Valibot, ArkType) works for validating the payload.

### Type guards

```ts
import { getAwsEvent, isAPIGatewayProxyEventV2 } from "@beesolve/lambda-fetch-api";

const event = getAwsEvent();

if (isAPIGatewayProxyEventV2(event)) {
  console.log(event.rawPath); // APIGatewayProxyEventV2
} else {
  console.log(event.path); // APIGatewayProxyEvent
}
```

## WebSocket Support

WebSocket handling is **not supported** out of the box. Lambda functions are request-response by nature and don't maintain persistent connections.

If you need WebSocket support, consider using [API Gateway WebSocket APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/apigateway-websocket-api.html) with separate `$connect`, `$disconnect`, and `$default` route handlers — each deployed as a standard `BunFunction` with the raw event signature.

## Migration Guide

If you're migrating from the previous Fetch API-based runtime (or from the official `bun-lambda` package), here's what changed and how to adapt.

### What changed

The previous runtime converted Lambda events into Fetch API `Request` objects and expected a `Response` back. The new runtime passes raw `(event, context)` directly — no conversion layer.

### Option 1: Use raw events (recommended for new code)

Replace your Fetch-style handler with a standard Lambda handler:

**Before (Fetch API style):**

```ts
export default {
  fetch: async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    return new Response(`Path: ${url.pathname}`);
  },
};
```

**After (raw event style):**

```ts
import type { APIGatewayProxyEventV2 } from "aws-lambda";

export const handler = async (event: APIGatewayProxyEventV2) => {
  return {
    statusCode: 200,
    body: `Path: ${event.rawPath}`,
  };
};
```

### Option 2: Keep Fetch API with the adapter (recommended for existing projects)

If you have existing Fetch-based handlers and want to keep them, install the companion package and wrap them:

```bash
npm i @beesolve/lambda-fetch-api
```

**Before (worked with old runtime directly):**

```ts
export default {
  fetch: async (request: Request): Promise<Response> => {
    return new Response("Hello!");
  },
};
```

**After (works with new runtime via adapter):**

```ts
import { asHttpV2Handler } from "@beesolve/lambda-fetch-api";

const fetch = async (request: Request): Promise<Response> => {
  return new Response("Hello!");
};

export const handler = asHttpV2Handler(fetch);

// Keep for local development with `bun run --serve`
export default { fetch };
```

Use `asHttpV1Handler` instead if your API is backed by API Gateway v1 (REST API).

### Summary of changes

| Aspect            | Old runtime                         | New runtime                                           |
| ----------------- | ----------------------------------- | ----------------------------------------------------- |
| Handler signature | `fetch(request: Request): Response` | `handler(event, context): any`                        |
| Event format      | Converted to Fetch `Request`        | Raw Lambda event (e.g., `APIGatewayProxyEventV2`)     |
| Response format   | Fetch `Response`                    | Lambda response object (e.g., `{ statusCode, body }`) |
| Fetch API support | Built-in                            | Via `@beesolve/lambda-fetch-api` adapter              |
| WebSocket support | Built-in (via Bun.serve)            | Not applicable (use API Gateway WebSocket APIs)       |
| Local development | `bun run --serve` with same file    | Same file works with dual-export pattern              |

## Why Raw Events?

The previous approach (converting Lambda events to Fetch API objects) introduced complexity and overhead:

1. **Conversion cost** — every invocation paid the price of constructing a `Request` and parsing a `Response`, even for non-HTTP triggers (SQS, S3, EventBridge, etc.)
2. **Lossy abstraction** — Lambda events contain metadata (request context, authorizer claims, stage variables) that doesn't map cleanly to HTTP headers
3. **Trigger lock-in** — Fetch API only makes sense for HTTP triggers, but Lambda functions handle many event sources
4. **Debugging friction** — when something goes wrong, you're debugging two layers: the event-to-Request conversion and your actual logic

The raw event approach means:

- Zero overhead — events pass through untouched
- Works with any Lambda trigger (HTTP, SQS, S3, EventBridge, DynamoDB Streams, etc.)
- Standard Lambda patterns — all AWS documentation and examples apply directly
- Fetch API is opt-in via `@beesolve/lambda-fetch-api` for those who want the dual-environment pattern
