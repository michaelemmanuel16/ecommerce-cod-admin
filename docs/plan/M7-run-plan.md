# M7 run plan (owner approved 2026-11-09: run all M7 issues, parallel where possible, owner reviews at the end)

Builder: agy (Gemini pro) in lanes a/b/c (`.claude/worktrees/m7-<lane>`, branch `m7/lane-<lane>`, test DB `ecommerce_cod_test_<lane>`). Schema only in lane A. Opus specs, reviews each lane diff, sends fix rounds, merges lanes one at a time into `feature/m7-lead-conversion`, re-runs checks after each merge, sets Linear status, runs the browser check on UI tickets. No real WhatsApp/SMS sends in tests.

| Wave | Lane A | Lane B | Lane C |
|---|---|---|---|
| 1 | COD-64: T05, T08, T09 | T06 (COD-64), T12 (COD-65) | T07 (COD-64) |
| 2 | COD-65: T10, T13 | T11 (COD-65) | T21 (COD-68, settings UI) |
| 3 | COD-66: T14, then T15, T16 | COD-67: T17, T18, T20 | T22 backend tests (COD-69) |
| 4 | T19 (COD-68) | T23 e2e (COD-69) | — |
| 5 | Opus: T24 /simplify, /cso, T25 full checks, T26 browser check, T27 PR #344 ready | | |

Stop point: PR #344 to develop with check output and screenshots. No merge. The live auto-confirm message test in T26 needs the owner's phone: Opus asks at the end.
