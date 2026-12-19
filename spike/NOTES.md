# bun build --compile spike, local findings (FEAT-001)

Bun 1.5.0 on linux-x64. Entry = `command/runtime.mts` with the dynamic `import(props.modulePath)` replaced by a
literal-path `import("<abs handler>")` (`spike/gen.ts`). Do not use a hoisted static import: the handler module
then runs before the `awslambda` global exists and `awslambda.streamifyResponse` throws at load (the invocation hangs).
Mock Runtime API: `spike/mock.ts`, runner `spike/run.sh <bin> <port> <events...>`.

## Cross-compile (assumption 1)
`bun build --compile --target=bun-linux-arm64 entry.mts --outfile bootstrap` from x64 fails in this sandbox with
"Failed to extract executable for 'bun-linux-aarch64-v1.5.0'". Workaround that works: download
`bun-linux-aarch64.zip` from the GitHub release, unzip, pass `--compile-executable-path=<that bun>`.
Result is `ELF 64-bit LSB executable, ARM aarch64` (`file`). Cannot execute locally (no qemu), arm64 run is for FEAT-002.

## Flag matrix (arm64 target, size bytes, gzip -6 size, real zip -9 only for plain/trim)
| flags | size | gz | result |
|---|---|---|---|
| (none) | 144,625,072 | 76,253,928 | zip 76,195,189 > 50MB zip limit |
| --minify | 144,625,072 | 76,253,202 | same size |
| --trim | 81,252,400 | 40,722,043 | zip 40,681,414, fits 50MB; 81MB unzipped < 250MB |
| --trim --minify | 81,252,400 | 40,721,115 | same |
| --bytecode (+/- --minify, --trim) | | | fails: TLA unsupported with cjs format |
| --bytecode --format=esm | 144,625,072 | | builds, size identical to plain (no visible effect) |
| --aot (any, arm64 target) | | | fails: "--aot can't cross-compile" |
x64 native for reference: plain 161MB, --trim 88.8MB, --aot 77.1MB, --aot --trim 51.2MB, --aot --no-compile-runtime 4.9MB
(run with `bun --aot-program-file`, so needs a Bun layer; native only, so an arm64 one must be built on arm64).
The current layer zip (full bun) is 76,248,396 bytes, so a layer needs the same trimming/other packaging.

## Local behaviour of compiled x64 binary (plain and --trim identical)
- success, thrown error (errorType/message/stack posted to /error), waitUntil (task finishes), streaming ReadableStream
  (mode=streaming, chunks arrive 100ms apart), awslambda.streamifyResponse + HttpResponseStream (prelude + 8 zero bytes, content-type ok),
  init error for missing export and for invalid _HANDLER (posted to /runtime/init/error): all OK.
- Compiled binary has NODE_ENV=production by default; Bun 1.4.5 compile gives development.
- argv0 is `bun`, Bun.version is the embedded runtime version.
- dynamic `import("/abs/file.mjs")` from disk works. Bare `import("zod")` resolves from cwd node_modules at runtime
  (works if cwd has node_modules; not in $bunfs). Bundled node_modules (zod) work.
- @opentelemetry/instrumentation-http + import-in-the-middle in handler bundle: handler loads and runs, no error (no hooks verified).
- --trim keeps APIs when access is dynamic (`Bun[name]`); spawn, zlib, bun:sqlite, node:crypto, S3Client, new Function all worked. ERR_FEATURE_REMOVED not triggered, a truly removed API was not found.

## Version mixing (assumption 7)
- 1.4.5 compiler silently ignores --trim (109MB, no error) and has no --aot.
- 1.4.5 compiler + 1.5.0 aarch64 exe, and 1.5.0 compiler + 1.4.5 exe (`--compile-executable-path`) both produce working binaries
  (the latter runs on x64 locally with Bun.version 1.4.5). The runtime embedded is the exe; the compiler version picks defaults (NODE_ENV).
- A compiled binary needs no Bun at run time, so synth-time version only matters for --trim availability and the downloaded target runtime (same version as the compiler unless the exe path is given).
