# Design principles

Written 25 Dec 2026. The owner answered the open questions on the same day.

Use this file to make design decisions without asking. Details are in `docs/mockups/v2/DESIGN-SPEC.md`.

## The bar

CodAdmin must look and feel like a high-end SaaS product. A screen that works but looks like a default admin template is not done.

## Fixed choices

- **Colours:** use the tokens in `frontend/src/styles/tokens.css` (`--pine`, `--mint`, `--gold`, `--coral`, `--violet`, `--ink`, `--bg`, `--card`, `--line` and their variants). That file is the only place for hex colours. Do not add a colour.
- **Fonts:** Plus Jakarta Sans for body text (14px). Bricolage Grotesque for headings and numbers. Do not add a font.
- **Corners:** chips 6px, controls 10px, cards 14px. No other values.
- **Layout:** grid gap 16px. Content is at most 1360px wide.
- **Icons:** lucide.
- **Components:** hand-written. No Shadcn. Use `ConfirmDialog`, never `window.confirm`.
- **Dark mode:** every light token has a dark value. Dark body text needs 4.5:1 contrast. Check each new screen in both modes.
- **Screen sizes:** breakpoints at 1100, 760 and 560px. The sidebar becomes a drawer at 760px. Agent pages under `/m` are phone first, with tap targets of 44px or more.

## Words on screen

- Short, plain, active. Sentence case.
- No ALL-CAPS labels. No "→" on buttons. No emojis.
- Say what happened and what to do next. An error names the problem and offers "Try again".

## Mockups

- Approved mockups are in `docs/mockups/v2/`. Read every mockup for the screen before you build, and compare your result with each one before you say it is done.
- Where a mockup and a written decision disagree, the decision wins.
- Numbers in a mockup are samples. Compute real numbers from the formula.
- An existing screen keeps its real UI. Do not invent a second version of it.

## How to decide

- Reuse a component before you write one.
- Show the user's next action first. Put detail behind a click.
- Empty, loading and error states are part of the screen. Build all three.
- The automatic checks (`npm run check:design`) must pass. They do not replace looking at the screen yourself.

## Notes

- Two component folders exist. `components/ui-v2` is the one for all new work: the rebuild uses it and `check:design` checks it. `components/ui` is the older set. About 25 files still use it. Do not add new uses. Move a screen to `ui-v2` when you rework that screen.
- `docs/mockups/v2/` is the only mockup reference. The "Unslop" commits are a pass that moved screens to this same v2 look. They are not a second design.
- The Tailwind config still has an older sky-blue `primary` palette. Do not use it in new work.
