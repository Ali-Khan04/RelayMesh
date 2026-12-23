# RelayMesh Fault Injection Lab

Open `/fault-lab` while running the frontend locally with `npm run dev`.

The control API is intentionally restricted to local Next.js development (`NODE_ENV=development`, `FAULT_LAB_ENABLED=true`, Host/Origin localhost). It uses the SSH key at `~/.ssh/relaymesh-deploy-key.pem` by default. Override with `RELAYMESH_SSH_KEY` or `RELAYMESH_SSH_BIN` in `.env.local` if needed.

Available live experiments:
- Orchestrator crash/recovery after payment success and durable inventory scheduling.
- Shipping failure with saga compensation and automatic shipping-service restore.
- Fifty identical payment reply deliveries for an existing completed order.
- Two concurrent orders competing for one temporary inventory unit.
- Restore normal orchestrator/shipping configuration and EC2-A root qdisc.

These actions create real test orders and mock-gateway ledger entries. Run only on the demo environment. The controller does not accept arbitrary commands. Each action is allow-listed and the UI asks for confirmation.

The 2,000 checkouts/s, p99 <400 ms, and million-order correctness requirements remain unverified until a dedicated capacity/correctness campaign is run. The page labels them accordingly.
