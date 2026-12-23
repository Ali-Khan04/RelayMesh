# Saga Trace Explorer

The dashboard can search Jaeger traces by an order UUID. The Next.js API route filters orchestrator spans using the `saga.order_id` attribute and returns a compact span timeline. The full trace remains available in Jaeger.

Local development requires the configured `RELAYMESH_JAEGER_URL` and network access to the Jaeger query port.
