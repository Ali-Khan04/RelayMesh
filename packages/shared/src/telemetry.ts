import {
  context,
  propagation,
  trace,
  SpanKind,
  SpanStatusCode,
} from "@opentelemetry/api";
import type { RequestHandler } from "express";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";

const entry = (process.argv[1] ?? "").replace(/\\/g, "/");
const service = entry.match(/services\/([^/]+)\//)?.[1] ?? "relaymesh";

process.env.OTEL_SERVICE_NAME ??= service;

const endpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ??
  `${(process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://127.0.0.1:4318").replace(/\/+$/, "")}/v1/traces`;

const exporter = new OTLPTraceExporter({ url: endpoint });

const sdk = new NodeSDK({
  serviceName: service,
  spanProcessors: [new SimpleSpanProcessor(exporter)],
});

sdk.start();

console.log(`[OTEL] Started service=${service}, endpoint=${endpoint}`);

const tracer = trace.getTracer("relaymesh", "1.0.0");

export function currentTraceHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  propagation.inject(context.active(), headers);
  return headers;
}

export const traceCarrier = currentTraceHeaders;

export async function withConsumerSpan<T>(
  queue: string,
  headers: Record<string, unknown>,
  message: any,
  work: () => Promise<T>,
): Promise<T> {
  const parent = propagation.extract(context.active(), headers);
  const span = tracer.startSpan(
    "rabbitmq.consume",
    {
      kind: SpanKind.CONSUMER,
      attributes: {
        "messaging.system": "rabbitmq",
        "messaging.destination.name": queue,
        "saga.order_id": String(message?.orderId ?? "unknown"),
        "saga.event.type": String(message?.type ?? message?.command ?? "unknown"),
      },
    },
    parent,
  );

  try {
    const result = await context.with(trace.setSpan(parent, span), work);
    span.setStatus({ code: SpanStatusCode.OK });
    return result;
  } catch (error) {
    span.recordException(error instanceof Error ? error : new Error(String(error)));
    span.setStatus({ code: SpanStatusCode.ERROR });
    throw error;
  } finally {
    span.end();
  }
}

export function httpTracingMiddleware(serviceName: string): RequestHandler {
  return (req, res, next) => {
    const carrier: Record<string, string> = {};
    const traceparent = req.header("traceparent");
    const tracestate = req.header("tracestate");

    if (traceparent) carrier.traceparent = traceparent;
    if (tracestate) carrier.tracestate = tracestate;

    const parent = propagation.extract(context.active(), carrier);
    const span = tracer.startSpan(
      `${req.method} ${req.path}`,
      {
        kind: SpanKind.SERVER,
        attributes: {
          "service.name": serviceName,
          "http.request.method": req.method,
          "url.path": req.path,
        },
      },
      parent,
    );

    res.once("finish", () => {
      span.setAttribute("http.response.status_code", res.statusCode);
      span.setStatus({
        code: res.statusCode >= 500 ? SpanStatusCode.ERROR : SpanStatusCode.OK,
      });
      span.end();
    });

    context.with(trace.setSpan(parent, span), () => next());
  };
}
