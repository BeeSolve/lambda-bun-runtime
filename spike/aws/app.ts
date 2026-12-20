import { resolve } from "node:path";
import { App, CfnOutput, Duration, RemovalPolicy, Stack, Tags } from "aws-cdk-lib";
import { Architecture, Code, Function, FunctionUrlAuthType, InvokeMode, Runtime } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { BunFunctionWithLayer, BunLambdaLayer } from "../../src/index";
import { readdirSync } from "node:fs";

const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: "eu-central-1" };
const app = new App();
const h = (f: string) => resolve(import.meta.dir, "handlers", f);
const common = { memorySize: 512, timeout: Duration.seconds(30) };

const compiled = new Stack(app, "BunCompileSpike-Compiled", { env });
const mk = (id: string, dir: string, handler: string, url = false) => {
  const fn = new Function(compiled, id, {
    ...common,
    functionName: `BunCompileSpike-Compiled-${id}`,
    runtime: Runtime.PROVIDED_AL2023,
    architecture: Architecture.ARM_64,
    handler,
    code: Code.fromAsset(resolve(import.meta.dir, "build", dir)),
    logGroup: new LogGroup(compiled, `${id}Logs`, {
      logGroupName: `/aws/lambda/BunCompileSpike-Compiled-${id}`,
      removalPolicy: RemovalPolicy.DESTROY, retention: RetentionDays.ONE_DAY,
    }),
  });
  if (url) {
    const u = fn.addFunctionUrl({ authType: FunctionUrlAuthType.NONE, invokeMode: InvokeMode.RESPONSE_STREAM });
    new CfnOutput(compiled, `${id}Url`, { value: u.url });
  }
};
mk("AotTrim", "c-aottrim", "basic.handler");
mk("AotPlain", "c-aotplain", "basic.handler");
mk("BasicTrim", "c-basic-trim", "basic.handler");
mk("BasicFull", "c-basic-full", "basic.handler");
mk("InitErrTrim", "c-initerr-trim", "initerr.handler");
mk("StreamTrim", "c-stream-trim", "stream.handler", true);
mk("StreamFull", "c-stream-full", "stream.handler", true);

const base = new Stack(app, "BunCompileSpike-Baseline", { env });
const zip = resolve(import.meta.dir, "build/layer", readdirSync(resolve(import.meta.dir, "build/layer")).find((f) => f.endsWith(".zip"))!);
const bunLayer = new BunLambdaLayer(base, "Layer", { assetZipPath: zip });
const mkb = (id: string, file: string, url = false) => {
  const fn = new BunFunctionWithLayer(base, id, {
    ...common, entrypoint: h(file) as `${string}.ts`, bunLayer, functionName: `BunCompileSpike-Baseline-${id}`,
    logGroup: new LogGroup(base, `${id}Logs`, {
      logGroupName: `/aws/lambda/BunCompileSpike-Baseline-${id}`,
      removalPolicy: RemovalPolicy.DESTROY, retention: RetentionDays.ONE_DAY,
    }),
  });
  if (url) {
    const u = fn.addFunctionUrl({ authType: FunctionUrlAuthType.NONE, invokeMode: InvokeMode.RESPONSE_STREAM });
    new CfnOutput(base, `${id}Url`, { value: u.url });
  }
};
mkb("Basic", "basic.ts");
mkb("InitErr", "initerr.ts");
mkb("Stream", "stream.ts", true);

const builder = new BunFunctionWithLayer(base, "Builder", {
  entrypoint: h("builder.ts") as `${string}.ts`, bunLayer, functionName: "BunCompileSpike-Baseline-Builder",
  memorySize: 3008, timeout: Duration.seconds(300),
  logGroup: new LogGroup(base, "BuilderLogs", { logGroupName: "/aws/lambda/BunCompileSpike-Baseline-Builder", removalPolicy: RemovalPolicy.DESTROY, retention: RetentionDays.ONE_DAY }),
});
void builder;
new Function(base, "AotLayer", {
  ...common, functionName: "BunCompileSpike-Baseline-AotLayer", runtime: Runtime.PROVIDED_AL2023, architecture: Architecture.ARM_64,
  handler: "basic.handler", layers: [bunLayer], code: Code.fromAsset(resolve(import.meta.dir, "build/layer-aot")),
  logGroup: new LogGroup(base, "AotLayerLogs", { logGroupName: "/aws/lambda/BunCompileSpike-Baseline-AotLayer", removalPolicy: RemovalPolicy.DESTROY, retention: RetentionDays.ONE_DAY }),
});

const kit = new Stack(app, "BunCompileSpike-Kit", { env });
const kitLayer = new BunLambdaLayer(kit, "Layer", { assetZipPath: zip });
const kitDir = "/projects/sandbox/spike-kit-basic/build/server";
const token = process.env.SPIKE_ORIGIN_TOKEN ?? "spike-token";
const kitFn = (id: string, mode: "compiled" | "layer", file: "handler" | "stream") => {
  const stream = file === "stream";
  const fn = new Function(kit, id, {
    memorySize: 1024, timeout: Duration.seconds(10),
    functionName: `BunCompileSpike-Kit-${id}`, runtime: Runtime.PROVIDED_AL2023, architecture: Architecture.ARM_64,
    handler: `${file}.handler`, environment: { ORIGIN_TOKEN: token },
    layers: mode === "layer" ? [kitLayer] : undefined,
    code: mode === "layer" ? Code.fromAsset(kitDir) : Code.fromAsset(resolve(import.meta.dir, `build/k-${file}-trim`)),
    logGroup: new LogGroup(kit, `${id}Logs`, { logGroupName: `/aws/lambda/BunCompileSpike-Kit-${id}`, removalPolicy: RemovalPolicy.DESTROY, retention: RetentionDays.ONE_DAY }),
  });
  const u = fn.addFunctionUrl({ authType: FunctionUrlAuthType.NONE, invokeMode: stream ? InvokeMode.RESPONSE_STREAM : InvokeMode.BUFFERED });
  new CfnOutput(kit, `${id}Url`, { value: u.url });
};
kitFn("CompiledStream", "compiled", "stream");
kitFn("CompiledBuffered", "compiled", "handler");
kitFn("LayerStream", "layer", "stream");
kitFn("LayerBuffered", "layer", "handler");

Tags.of(app).add("spike", "bun-compile");
