# Capacity sizing

Little's law: `L = λW`, where `L` is average in-flight work, `λ` is arrival rate and `W` is average time in the system.

At the target arrival rate of 2,000 checkouts/s and an illustrative mean time of 0.2 s, the average in-flight checkout count would be `L = 2,000 × 0.2 = 400`. This is an illustration, not a measured value.

For an M/M/c estimate, measure arrival rate `λ`, service rate per worker `μ`, and worker count `c`. Utilization is `ρ = λ/(cμ)`; stable operation requires `ρ < 1`. Record measured per-service latency and concurrency before sizing payment and orchestrator workers.
