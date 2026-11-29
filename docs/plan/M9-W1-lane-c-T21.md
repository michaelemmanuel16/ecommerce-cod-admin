# M9 wave 1, lane C: COD-81 task T21 (workflow engine core)

Worktree: `.claude/worktrees/m9-c`. Branch `m9/lane-c` (from `feature/m9-inbox-and-messages`). Test DB `ecommerce_cod_test_c` (docker container `ecommerce-postgres-dev`, user `ecommerce_user`, password in `backend/.env.test`). Redis is the docker container `ecommerce-redis-dev`. Do NOT change `prisma/schema.prisma` or add migrations: lane A owns the schema this wave.

Read the repo `CLAUDE.md` and `docs/plan/M9.md` (section "Approved scope", rows T21 to T25) first. Then read `src/services/workflowService.ts` and `src/queues/workflowQueue.ts` in full.

## Problem
`wait` is a `setTimeout` inside the worker (`workflowService.ts` around line 997). It holds a worker for the whole wait, and a restart loses it. `http_request` must make a real, safe call.

## Build
1. **Wait as a Bull delayed job.** When a run reaches a `wait` step, it saves its state and stops. It adds a delayed job on the workflow queue (`delay` = wait time) that carries `executionId`, the next step index and the run context it needs. The resume job loads the execution and continues from that step. No worker is held during the wait. The job id is deterministic (`wf-resume:<executionId>:<stepIndex>`) so a double add does nothing. Because Bull keeps delayed jobs in Redis, a server restart keeps pending waits. Until lane A's schema merges, keep step state in the existing `WorkflowExecution.output` JSON under a `steps` key and the pending resume time under `resumeAt`; put one `// M9-T21: move to WorkflowExecution.steps/resumeAt columns after schema merge` comment where it goes. Status while waiting: `waiting`.
2. **http_request.** Real call with `fetch` or the HTTP client already in `package.json` (do not add a dependency). Timeout 10 s. Methods GET, POST, PUT, PATCH, DELETE. Only `http` and `https`. Resolve the host first and refuse private, loopback, link-local, CGNAT and metadata addresses (IPv4 and IPv6, including `169.254.169.254`, `::1`, `fc00::/7`, `100.64.0.0/10`), and refuse redirects to them (follow at most 3 redirects, checking each). Response body stored truncated to 10 KB. A refused or failed call fails the step with a clear error.
3. **10 minute cap.** A run that has been executing for more than 10 minutes, NOT counting time spent in waits, stops and is marked `failed` with reason `time_limit`.
4. **Trigger coverage.** Order created and order status changed fire workflows from the order state machine / order service, so every path fires them: screen, agent app, MCP, CSV import, webhook order and payment settlement. Find each path, and add a test per path that the trigger fires once (not twice). If a path today fires from a controller instead, move it so it fires once from the service.
5. **Queue down.** Today a queue add waits 5 s and throws ("Workflow queue is currently unavailable", around line 271). The plan default is an outbox table, which lane A adds this wave (`WorkflowTriggerOutbox`). For now: when the add fails, log a warning and keep the event in a small in-process retry (max 3 tries, 30 s apart) so the order write never fails because of the queue; leave one `// M9-T21: write to WorkflowTriggerOutbox after schema merge` comment. Order creation must never fail or wait 5 s because Redis is down (test this).
6. Do not change workflow action behaviour other than `wait` and `http_request`. Actions still go through services (no raw `prisma.order.update` in workflow code).

## Tests
- Unit tests: wait schedules a delayed job with the right delay and id and frees the worker (100 waits, all workers free); resume continues from the right step; SSRF guard refuses each address class and a redirect to a private address; 10 s timeout; 10 minute cap ignores wait time.
- Integration test against `ecommerce_cod_test_c` with the real Redis: a 2 s wait, close and re-create the queue (simulated restart), the run still finishes once.
- Trigger path tests from step 4.
- Run only the files you add or change: `npx jest --runInBand --forceExit <files>` with `timeout 900`, plus `npx jest --runInBand --forceExit src/__tests__/unit`. Never the full suite.
- `npx prisma generate && npx tsc --noEmit && npm run lint`.

## Report
One commit: `feat(M9): workflow wait on Bull delayed jobs, safe http_request, run cap (COD-81 T21)`. Do not push. Reply with: commit sha, files changed, check output, the trigger paths you found and where each now fires, anything you changed from this spec and why.
