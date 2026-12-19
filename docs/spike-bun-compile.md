# Spike: `bun build --compile` as a Lambda `bootstrap`

Branch `spike/bun-compile`. Bun 1.5.0, eu-central-1, `provided.al2023`, arm64, 512 MB (1024 MB for kit-on-lambda).
Spike code: `spike/` (local experiments, notes in `spike/NOTES.md`) and `spike/aws/` (CDK app, handlers, `cold.sh`, raw REPORT lines in `spike/aws/cold-*.txt`).

The original list of eight assumptions was not in the task files, so the numbering below is the one used in the task's feature split
(FEAT-001 covered 1, 5, 6, 7 locally; FEAT-002 covered 2, 3, 4, 5, 8 on AWS). Each row states the assumption as it was tested.

## Results

| # | Assumption | Verified | Evidence |
|---|---|---|---|
| 1 | An x64 build host can produce an arm64 `bootstrap` with `bun build --compile`. | Partially | `--target=bun-linux-arm64` alone failed here ("Failed to extract executable for 'bun-linux-aarch64-v1.5.0'"). Downloading `bun-linux-aarch64.zip` from the GitHub release and passing `--compile-executable-path=<bun>` works; `file` reports `ELF 64-bit LSB executable, ARM aarch64`. The result runs on Lambda (row 2). `--aot` cannot cross-compile at all ("--aot can't cross-compile"). |
| 2 | The compiled binary works as `bootstrap` on `provided.al2023` arm64 and behaves like the layer runtime (success, thrown error, init error, `waitUntil`, streaming). | Yes | Success: 200, `arch: arm64`, `Bun.version 1.5.0`, `NODE_ENV=production`. Thrown error: `FunctionError: Unhandled`, `{"errorType":"Error","errorMessage":"boom",...}` (same as layer). Init error (top-level throw): `INIT_REPORT ... Status: error Error Type: Runtime.Unknown` and the error payload surfaces, same as layer. `waitUntil`: `WAITUNTIL_DONE` logged. Streaming via Function URL `RESPONSE_STREAM` with `awslambda.streamifyResponse` + `HttpResponseStream.from`: status 201, custom headers, chunks 300 ms apart, on compiled trim, compiled full and layer. |
| 3 | Cold start is not worse than the current layer (`/opt/bun /opt/runtime.js`). | Yes (equal) | 7 forced cold starts each (env var update), medians, ms: layer baseline Init 155 + Duration 19 = 179; compiled `--trim` Init 123 + Duration 59 = 180; compiled untrimmed Init 123 + Duration 61 = 182. Compiled moves time from Init to the first invoke (the handler is imported on first request), the sum is the same. Max memory 33 MB compiled vs 35 MB layer. With kit-on-lambda (below) compiled sum is about 5% lower. |
| 4 | The binary fits Lambda package limits. | Partially | `--trim`: 81.3 MB binary, 41.9 MB CDK zip, direct upload fits the 50 MB zip limit. Untrimmed: 144.6 MB binary, 78.6 MB zip, does not fit the 50 MB direct limit but CDK uploads it as an S3 asset and CloudFormation deployed and ran it (limit is 250 MB unzipped). So untrimmed works only through S3, as the current 76 MB layer does. |
| 5 | `--no-compile-runtime` (program file run by the Bun layer) is usable. | Yes, but only built on arm64 | `--no-compile-runtime` requires `--aot`, and `--aot` cannot cross-compile, so it cannot be built on x64. It can be built natively on arm64: a Lambda function in the spike ran `/opt/bun build entry.mts --compile --aot --no-compile-runtime` and produced a 2.1 MB program file in about 1 s (`--aot` alone 67.8 MB, `--aot --trim` 43.5 MB). Run as `exec /opt/bun --aot-program-file /var/task/prog.aot` on the layer it works (handler OK). `--aot` runs a type check and rejected `mod.default` on the dynamic import (TS2339), so `runtime.mts` needs a cast for `--aot`. Cold start: Init 186 + Duration 16 = 203 ms (layer baseline 179 ms). Also tested natively compiled `--aot` binaries as bootstrap: `--aot --trim` Init 152 + Dur 25 = 177 ms, `--aot` Init 165 + Dur 37 = 202 ms. No cold start gain from AOT for this handler. |
| 6 | The handler can be loaded inside the compiled binary (dynamic import, external modules, OTel). | Partially | Local x64 only (`spike/NOTES.md`): a hoisted static import breaks (handler runs before the `awslambda` global exists), a literal-path `import("<handler>")` works and is bundled; `import("/abs/file.mjs")` from disk works; bare `import("zod")` resolves from `cwd` `node_modules` only if present (not inside `$bunfs`); bundled node_modules work; `@opentelemetry/instrumentation-http` and `import-in-the-middle` load without error but hook behavior was not verified. The `_HANDLER` value only needs the export name. On Lambda the bundled handler worked (rows 2 and 8). |
| 7 | Compiler and embedded runtime versions can differ (Bun 1.4.5 vs 1.5.0). | Yes (local) | Compiler 1.4.5 ignores `--trim` silently (109 MB) and has no `--aot`. 1.4.5 compiler with a 1.5.0 aarch64 executable, and 1.5.0 compiler with a 1.4.5 executable, both give working binaries; the embedded runtime is the executable, the compiler picks defaults such as `NODE_ENV`. Not re-run on Lambda. |
| 8 | kit-on-lambda output (`handler.js`, `stream.js`), origin-token protection and streaming work compiled. | Yes (CloudFront not tested) | `examples/basic` built with the kit-on-lambda `bun` adapter, `runtime: "bun"`, `bun --bun run build` (plain `bun run build` fails: "Bun is not defined"). `server/handler.js` and `server/stream.js` compiled with `--trim` (81.4 MB each, 21 modules) and deployed behind Function URLs (buffered and `RESPONSE_STREAM`), side by side with the layer. Identical results on both: no token 403, wrong token 403, correct `x-origin-token` 200 with the page (2008 bytes), `/api/hello` JSON, `/redirect` 302, `/nonexistent` 404, `/cookies` sets cookies. Cold starts, median Init + Duration, ms: stream compiled 189 + 89 (278) vs layer 215 + 75 (290); buffered compiled 190 + 86 (276) vs layer 218 + 79 (297). Not tested: CloudFront in front, the real `BunFunction` CMR path (see risks). |

## API shape recommendation

Keep it opt-in and separate from the layer path, because the compiled function has no runtime layer and no `_HANDLER` module resolution.

- Add a third construct, `BunCompiledFunction extends Function` (runtime `PROVIDED_AL2023`, `ARM_64`, handler `<name>.<export>` kept for the log and `_HANDLER` check), instead of a flag on `BunFunction`. The asset is a directory with one file, `bootstrap`.
- Props: same `entrypoint`, `exportName`, `buildArgs` as the base props. Add `compile?: { trim?: boolean (default true), executablePath?: string }`. `trim: false` yields a 78 MB zip that only deploys through the S3 asset path, so keep `true` as default and document it.
- Build step at synth: generate the entry from `command/runtime.mts` with the literal-path `import()` (as `spike/gen.ts` does; better to make `runtime.mts` export a `run(handlerModule)` function), then `bun build --compile --trim --target=bun-linux-arm64 --compile-executable-path=<downloaded aarch64 bun>`. The construct (or the CLI) must download `bun-linux-aarch64.zip` for the pinned version, since `--target` alone failed to fetch it here. Cache it like `buildLayer.ts` does.
- Pin the compiler: `--trim` needs Bun 1.5 at synth time; fail with a clear message on 1.4.x because it ignores `--trim` and produces a 109 MB binary.
- Do not ship `--aot` / `--no-compile-runtime` as a public option yet. It needs an arm64 build host (for example an arm64 CI runner or a build Lambda as in the spike), has no measurable cold start gain, and is experimental. Its one benefit is a 2 MB function package on top of the existing layer.
- kit-on-lambda: a `runtime: "bun"` option could pass `compile: true` to `BunFunction` once the construct exists; the adapter output needs no change.

## Remaining risks

- Experimental flags: `--trim` and `--aot` are labeled experimental. `--trim` kept every API used in the local test (spawn, zlib, bun:sqlite, node:crypto, S3Client, `new Function`), but no handler was found that hits `ERR_FEATURE_REMOVED`; a code path that reaches a removed API only fails at run time.
- Each compiled function embeds a full Bun (81 MB trimmed). Ten functions mean ten copies; a shared layer or CMR is smaller to deploy. Deploy time of the 42 MB zip was acceptable, the 78 MB one took longer.
- Direct upload only works with `--trim`; untrimmed needs the S3 asset path.
- Bun 1.5.0 cross-compile needed a manually downloaded executable; the failure might be sandbox specific (network or cache), not verified outside it.
- The CMR path (`BunFunction`) was not used for the baseline because `src/artifacts.json` is an empty placeholder and no runtime is published in this account. The baseline is `BunFunctionWithLayer` with a layer built by `command/buildLayer.ts`. A comparison against the CMR (where Bun is already on the host image) may differ.
- CloudFront with origin-token injection and OAC was not deployed; only the runtime check (`protectFetch`, env `ORIGIN_TOKEN`, header `x-origin-token`) was tested through Function URLs.
- OpenTelemetry auto-instrumentation inside a compiled binary was only checked for load, not for patching. `import-in-the-middle` needs real runtime `import`s from `node_modules`, which conflicts with bundling.
- Source maps and stack traces show `/$bunfs/root/bootstrap:LINE`, not the handler file name.
- Cold start numbers come from one handler, one region and 7 samples per variant, a small tiny handler and a small SvelteKit app. Large bundles may show a larger difference.
- The spike code is not part of the published package. Generated artifacts are in `.gitignore` (`spike/aws/build`, `cdk.out`).

## How it was run

```
export PATH=/projects/sandbox/.bunvers/1.5.0/bun-linux-x64:$PATH
bun spike/gen.ts spike/aws/handlers/basic.ts spike/aws/build/basic.entry.mts
bun build --compile --trim --target=bun-linux-arm64 --compile-executable-path=spike/cache/arm150/bun-linux-aarch64/bun \
  spike/aws/build/basic.entry.mts --outfile spike/aws/build/c-basic-trim/bootstrap
bun command/buildLayer.ts --out spike/aws/build/layer
cd spike/aws && cdk deploy --all     # stacks BunCompileSpike-Compiled / -Baseline / -Kit, tag spike=bun-compile
./cold.sh BunCompileSpike-Compiled-BasicTrim 7   # env var update forces a cold start, prints the REPORT line
```

Cold start medians (ms, 7 runs each, `spike/aws/cold-*.txt`):

| Variant | Init | Duration | Sum | Max memory |
|---|---|---|---|---|
| Layer baseline (`BunFunctionWithLayer`) | 155 | 19 | 179 | 35-39 MB |
| Compiled `--trim` | 123 | 59 | 180 | 33-35 MB |
| Compiled untrimmed | 123 | 61 | 182 | 32-35 MB |
| Compiled `--aot --trim` (built on arm64) | 152 | 25 | 177 | 37-39 MB |
| Compiled `--aot` (built on arm64) | 165 | 37 | 202 | 38-39 MB |
| Layer + `--aot --no-compile-runtime` program file | 186 | 16 | 203 | 40-42 MB |

## Cleanup

All three stacks destroyed with `cdk destroy --all --force`. Verified afterwards in eu-central-1: no `BunCompileSpike*` stack not in `DELETE_COMPLETE`, no functions, no log groups with prefix `/aws/lambda/BunCompileSpike`, no layers, no secrets, no resources tagged `spike=bun-compile`. The account was already CDK-bootstrapped (`CDKToolkit`), so nothing was bootstrapped. The spike's CDK assets and three `spike-bun-compile/*` objects (used to move arm64 build outputs out of the build Lambda) were deleted from `cdk-hnb659fds-assets-488952773846-eu-central-1`; all objects newer than the session start were mine and were removed. Other stacks in the account (`KitOnLambdaInteg-*`, `CDKToolkit`) were not touched.
