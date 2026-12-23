# RelayMesh frontend integrations

The frontend now includes live AWS health checks, Prometheus process metrics, an order checkout form, order lookup, and automatic status polling.

## Local development

1. From Git Bash, run `bash frontend/scripts/start-aws-tunnels.sh` from the repository root if the six health tunnels are not already running.
2. Keep `.env.local` values current. The included patch sets the current EC2 public endpoints for the Order API and Prometheus, while health checks use localhost SSH tunnels.
3. Start Next.js: `cd frontend && npm run dev`.
4. Visit `http://localhost:3000`.

The Order API and Prometheus URLs in `.env.local` are server-only variables. They are restricted by the AWS security groups in the current development setup. For hosting the frontend inside AWS, change these variables to the appropriate private addresses and configure security-group access accordingly.

`Probe RTT` includes the local Next.js process and SSH tunnel path; it is not pure service execution time. Prometheus process RSS is a process metric, not checkout throughput. The current backend does not expose checkout counters or request-duration histograms, so the dashboard does not fabricate those metrics.
