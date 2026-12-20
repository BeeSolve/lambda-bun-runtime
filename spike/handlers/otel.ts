import { registerInstrumentations } from "@opentelemetry/instrumentation";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
registerInstrumentations({ instrumentations: [new HttpInstrumentation()] });
export const handler = async () => ({ otel: true });
