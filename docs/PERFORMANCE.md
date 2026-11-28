# Tally burst performance

A minute-long test window can contain many independent saves. To measure the slowest agent, this test releases all submissions together and records each confirmed response against the same start time.

## November 28, 2026 measurements

Each cell is the median of three local runs. There were 10,000 distinct agents, 500 teams of 20, a native PostgreSQL 17.12 database and a 32-connection pool. The baseline was commit `24110cb`. Each timed submission contained one saved internet account and one order for two mobile lines.

| Workload | Version | 50% confirmed | 95% confirmed | 99% confirmed | Last confirmation |
| --- | --- | ---: | ---: | ---: | ---: |
| No games | Before | 2.924 s | 3.251 s | 3.279 s | 3.284 s |
| No games | Updated | 1.101 s | 1.820 s | 1.878 s | 1.893 s |
| 500 live Bingo games | Before | 4.976 s | 5.233 s | 5.257 s | 5.261 s |
| 500 live Bingo games | Updated | 1.876 s | 3.037 s | 3.133 s | 3.159 s |

All runs reconciled exactly 10,000 calls, 10,000 orders, 20,000 lines and 10,000 receipts after 100 duplicate submissions. Live runs recorded 10,000 scoring credits. Refresh signals fell from a median of 10,000 to 509 per live burst. This counts database notifications before network fan-out.

One teammate observed the first agent’s winning score in each live run. Measured from burst start, median visibility improved from 5.267 s to 3.161 s. Measured from the submitting agent’s own acknowledgement, the median wait **increased from 0.611 s to 2.824 s**. This is one observer per run. The benchmark does not measure everyone’s screen.

The driver feeds requests through the real Node handler into native PostgreSQL on loopback and imposes no client-side concurrency cap. A local transport carries empty database notifications into the browser’s actual refresh coalescer. Production network latency, Vercel autoscaling, Supabase gateway and WebSocket delivery, and device rendering require separate measurement.

## Reproduce on a disposable local database

From the repository root on a machine supported by embedded-postgres, use Node 22 and an unprivileged operating system account.

```sh
npm ci
npm ci --prefix scripts/burst
node scripts/burst/run.mjs 10000
node scripts/burst/run.mjs 10000 live
node scripts/burst/run.mjs 40 live --check-cutoff
```

Each invocation creates its own temporary database, random credentials and loopback listener. JSON reports elapsed milliseconds from burst release, receipt and score counts, signal count and observer timings. The cutoff check holds a transaction across the deadline, starts finalization on a second connection, commits the eligible score, then submits a late tally. The final frame must include the first score and exclude the second.

## Independent CI check

The same driver ran on a GitHub-hosted Linux runner with native PostgreSQL and Node 22. In one run, the last confirmation took 5.147 s without games and 8.756 s with 500 games. With games, the 95th percentile was 8.362 s and the observed teammate saw the score at 8.759 s from burst start. Both runs had exact totals after all retries. The separate two-connection cutoff check passed. Hardware and scheduling affect absolute latency. [CI run and logs](https://github.com/shlbi/retain/actions/runs/46185484024)

## Earlier polling workload

The earlier baseline simulated 10,000 open workspaces over three 30-second cycles. Its 91,100 requests completed in 91.2 seconds with 96 HTTP requests in flight and a single PGlite database connection. For its 1,100 tally requests the p95 was 113.4 ms after dispatch and 1.329 s including the driver's queue. That experiment had no live games. Its total runtime is the length of a mixed workload, not a per-agent wait.

## Hosted capacity

Match the Vercel region, Supabase compute and connection settings in staging, and coordinate a hosted load test with the providers. Ramp gradually to 10,000 synthetic authenticated clients before running the one-shot write burst. Include the normal dashboard reads and the actual Realtime join, heartbeat and reconnect behavior. Measure tap-to-preview, tap-to-confirmed-save, time others see the score, and final-board visibility across multiple teams and devices. Report p50, p95, p99, last response, timeouts, saturation and equality of final standings. Match database totals and game credits to expected results after retries.
