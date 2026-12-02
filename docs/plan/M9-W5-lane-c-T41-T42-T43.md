# M9 wave 5, lane C: COD-84 T41 (Workflows list and gallery), T42 (builder), T43 (run history and Run button)

Read `M9-W5-common.md` first. Mockup `docs/mockups/v2/workflows.html`. Backend (all merged): `routes/workflowRoutes.ts`, `controllers/workflowController.ts`, `services/workflowRunService.ts`, `services/workflowValidation.ts`, `data/workflowTemplates.ts`, catch-up preview, `/meta/regions`. Note: `GET /api/workflows` now returns `{ workflows, summary }`, not `{ workflows }` only; fix every client of it. Frontend now: `pages/Workflows.tsx`, `pages/WorkflowWizard.tsx`.

## Commit 1: T41 list, gallery, switch, delete
1. Restyle `/workflows` to the mockup: summary tiles (active count, runs today, failures today), tabs All / Active / Inactive, search, rows with runs in 30 days, success and failed counts, last run, the active switch.
2. Delete asks to confirm, then calls the API.
3. Gallery from `GET /api/workflows/templates`: a card whose `available` is false shows its message ("Needs WhatsApp in Connections") and cannot be used; no "Shopify order import".
4. Commit: `feat(M9): workflows list and gallery (COD-84 T41)`.

## Commit 2: T42 builder (5 steps)
1. Rebuild `WorkflowWizard.tsx` to the mockup's five steps: Trigger (order created, status change, schedule, payment, webhook, manual; the webhook trigger shows its URL and the regenerate-token action), Conditions (fields and operators the validation accepts; "Region is X" uses `/meta/regions`), Actions (the actions the backend accepts; no `assign_agent`, no `add_tag`; "Assign to" picker: roles and people, split Evenly or Weighted with weights), Catch-up switch (shows "N would be assigned now" from the preview API), Review with Test run.
2. Test run calls `POST /:id/test` and shows the plan step by step; it says nothing was sent. For a new unsaved workflow, save as inactive first, then test.
3. Show the API's validation messages next to the right field.
4. Commit: `feat(M9): workflow builder (COD-84 T42)`.

## Commit 3: T43 run history and Run button
1. Run history on the workflow page: runs with status, source, order link, start and finish; open one to see each step's result and error; a failed run has Retry (409 messages shown as they come).
2. Run button in three places: the workflow row, the order drawer, and the orders bulk bar (selected orders, up to 500). The run dialog picks the workflow (active ones) for the drawer and bulk bar. On `warning: 'already_ran'`, show the order count and a "Run again anyway" confirm that sends `confirm: true`.
3. Commit: `feat(M9): workflow run history and Run button (COD-84 T43)`.

## Tests (besides the common list)
List reads `{ workflows, summary }`; unavailable template cannot be picked; validation message shows on the field; test run shows plan; already-ran warning then confirm sends `confirm: true`; retry button only on failed runs.
