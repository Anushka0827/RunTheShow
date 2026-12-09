# Run of Show

**Three AI agents plan your event. One of them is paid to find fault.**

Enter event type (or **Other / custom**), date, budget, participant count, and optional plain-text notes. A crew of three agents produces a **run-of-show schedule**, a **budget split**, a **resource plan**, and a **dated, owned checklist**, and you can watch them argue while they do it.

| Agent | Job | Where |
|---|---|---|
| ◆ **Mastermind** | Reads the brief, derives context & strategy (`posture`, `dependencies`, `constraints`, `watchouts`), breaks the job into assignments, and **re-assigns** targeted fixes when rejected | `src/agents/mastermind.js` |
| ■ **Workhorse** | Executes Mastermind's strategy & assignments: drafts schedule, budget, resources, and checklist, records assumptions, and applies targeted repairs with `addressedIssues` provenance | `src/agents/workhorse.js` |
| ▲ **Devil's Advocate** | 23 explicit checks across deliverables (arithmetic, overlaps, dependencies, crowd safety, outdoor weather, power load, Wi-Fi density, catering throughput, setup window, note coverage) returning structured issue contracts (`affectedSection`, `affectedItem`, `reason`, `recommendedFix`) | `src/agents/devilsAdvocate.js` |

The loop (`src/agents/orchestrator.js`) is bounded to 3 rounds, runs a final independent `verifyPlan` gate (`verified` / `verified_with_warnings` / `not_verified`), records a replayable war-room trace, and passes the verified baseline to the **Event Resilience Lab** (`src/agents/resilienceLab.js`) to simulate event-specific disruptions without mutating the baseline plan.

## What makes it different

- **The rejections are real.** The Workhorse's first draft is a fast template pass. The Devil's Advocate then catches genuine problems from your inputs: contingency under 10%, food under the per-head floor, check-in for 500 guests overrunning into the next block, tasks already overdue, budget lines nobody owns. Try the **Stress test** preset (hackathon in 10 days, 400 guests, ₹1.5L).
- **It tells you when the plan cannot work.** If the budget cannot satisfy the food floor even after every other line is squeezed, the app does not pretend. It reports an *accepted risk* that needs a human decision.
- **Ground-reality details:** overdue tasks are pulled into the next 7 days (critical first) and marked RUSH, late finishes are flagged against noise curfews, check-in bottlenecks are flagged, money is conserved to the rupee (largest-remainder allocation). Free-text notes (`src/domain/requirements.js`, English + Hinglish) size workstation spares, kW power load, Wi-Fi access points, setup crew hours, catering stations, staggered waves, and multi-meal schedules.
- **Gemini is optional and fenced.** With `GEMINI_API_KEY` set, each agent also asks Gemini (Mastermind: priorities and watch-outs; Workhorse: up to 4 event-specific extra tasks and optional resource notes; Devil's Advocate: field notes). Enumerated, numeric, and sanitised `userNotes` data fields are sent inside JSON only, output is schema-checked and sanitised, and any failure falls back to the rules engine.
- **Frontend:** scrolling editorial landing page (`/` with original inline SVGs in `public/img/`, CSS scroll-driven reveals + `IntersectionObserver` fallback, native `<details>` FAQ) leading via **Take a trial** into the stage-manager "call sheet" planner (`/app.html`) on warm paper with ink and brick/pine/saffron accents. No blue or purple, no gradients as decoration. Replayable war room, verification badge and planning assumptions, budget bar with per-line "changed after review" deltas, resource plan cards, tickable checklist (saved locally), Event Resilience Lab cards, `.ics` calendar export, copy-as-text, print stylesheet.

## Run it

```bash
npm start            # http://localhost:8080  (Node 20+, zero dependencies)
npm test             # 53 tests, node:test
GEMINI_API_KEY=... npm start   # optional AI layer; GEMINI_MODEL overrides the model
```

## Demonstration Scenarios (Recorded Test Evidence)

| Scenario | Input | Initial blockers caught | Correction applied | Final verdict |
|---|---|---|---|---|
| 1. Impossible budget | Hackathon, 400 guests, ₹50,000, `2 meals, 400 laptops` | `CONTINGENCY_LOW`, `CATERING_BELOW_FLOOR`, `SCHEDULE_OVERLAP`, `BUDGET_LINK_MISSING`, `WIFI_CAPACITY`, `CATERING_THROUGHPUT`, `SETUP_TIME`, `REQUIREMENT_UNFUNDED`, `NOTES_NOT_REFLECTED` | Budget rebalanced to floors; schedule repacked/expanded; checklist tasks added | `approved_with_risks` (2 rounds, 23/23 checks, accepted risks `CATERING_BELOW_FLOOR`, `REQUIREMENT_UNFUNDED` + `UNDERFUNDED`) |
| 2. Complex hackathon | Hackathon, 400 guests, ₹12,00,000, `400 laptops, charging, wifi, 2 meals and snacks, 24-hour run` | `CONTINGENCY_LOW`, `SCHEDULE_OVERLAP`, `BUDGET_LINK_MISSING`, `POWER_CAPACITY`, `WIFI_CAPACITY`, `CATERING_THROUGHPUT`, `SETUP_TIME`, `NOTES_NOT_REFLECTED` | Contingency topped up; 24h schedule + setup + meals expanded; power/AP/snack tasks added | `approved_with_risks` (2 rounds, 23/23 checks, human-owned `LATE_FINISH` curfew check) |
| 3. Last-minute event | Corporate offsite, 60 guests, ₹4,00,000, tomorrow (`2026-12-10`) | `CONTINGENCY_LOW`, `CHECKLIST_PAST_DUE`, `BUDGET_LINK_MISSING` | Overdue tasks compressed into achievable window (`RUSH`), dependencies preserved | `approved_with_risks` (2 rounds, 23/23 checks, `TIMELINE_TIGHT` risk) |
| 4. Agent disagreement & repair | Hackathon, 1,500 guests, ₹35,00,000, `1500 PCs, 24-hour, meals and snacks` | `CONTINGENCY_LOW`, `SCHEDULE_OVERLAP`, `BUDGET_LINK_MISSING`, `POWER_CAPACITY`, `WIFI_CAPACITY`, `CROWD_SAFETY`, `CATERING_THROUGHPUT`, `SETUP_TIME`, `NOTES_NOT_REFLECTED` (+ Round 2 `REQUIREMENT_UNFUNDED`) | Workhorse repaired schedule, checklist, and rebalanced `tech`/`catering` across rounds | `approved_with_risks` (3 rounds, 23/23 checks, `CHECKIN_BOTTLENECK`, `LATE_FINISH`) |
| 5. Unfixable constraint | Hackathon, 400 guests, ₹1,50,000, in 10 days | `CONTINGENCY_LOW`, `CATERING_BELOW_FLOOR`, `SCHEDULE_OVERLAP`, `CHECKLIST_PAST_DUE`, `BUDGET_LINK_MISSING` | Donors squeezed to floors; overdue tasks compressed; infeasible food gap flagged | `approved_with_risks` (2 rounds, 23/23 checks, accepted `CATERING_BELOW_FLOOR`, `UNDERFUNDED`, `TIMELINE_TIGHT`) |
| 6. Disruption resilience (Resilience Lab) | Verified 400-laptop 24h hackathon (`₹12,00,000`) | Post-verification simulations: +20% attendance, 25% power/Wi-Fi drop, 45m program slip, 45m vendor delay, 30% crew no-show | Deterministic impacts computed (e.g. `res-schedule` absorbed by 522m flex buffer; `res-infrastructure` ₹21,000 reserve draw + 45m slip) with recovery options | `verified_with_warnings` baseline preserved; 5 scenarios simulated (20% no-overflow score) |

## Deploy (Vercel, free tier)

The UI is served statically from `public/`; the three `/api/*` routes are Vercel functions in `api/` that reuse the same handler as the local server.

```bash
npm i -g vercel        # or: npx vercel
vercel login
vercel --prod          # accept defaults; framework preset: Other
```

Or import the GitHub repo at vercel.com/new (framework preset **Other**, leave build/output settings alone; `vercel.json` sets them).

Optional AI layer: Project Settings, Environment Variables, add `GEMINI_API_KEY` (and `GEMINI_MODEL` if you want), then redeploy.

Notes: the rate limiter is in-memory per warm function instance (fine for a demo, use a shared store to scale). The included `Dockerfile` still works for Cloud Run / Render.

## Engineering notes

- **Security:** strict CSP (`default-src 'none'`, no inline script or style), `nosniff`, `no-referrer`, COOP/CORP, input validation with allow-lists (no free text reaches the model), 2 KB body cap, content-type check, per-IP rate limiting, path-traversal guard, non-root container, API key only in a server-side header. Frontend builds DOM with `textContent` only.
- **Efficiency:** no dependencies, no build step, the whole plan is computed in a few milliseconds; static assets are cacheable.
- **Accessibility:** semantic landmarks, labelled fields with `aria-describedby` error slots and focus-to-first-error, polite live region narrating the agents, skip link, visible focus ring, 44px targets, tables with captions and scoped headers, status never conveyed by colour alone (every badge has a shape and a label), `prefers-reduced-motion`, forced-colors support, axe-core clean.
- **Testing:** validation (incl. prototype-key injection and 500-char notes cap), deterministic requirement extraction (`extractRequirements` with English/Hinglish/XSS/cap tests), every event type (including `custom`) across small, large and infeasible scenarios (money conserved, no negative lines, dates in range, loop terminates), resource-aware 1500-PC hackathon convergence, advisor sanitisation and prompt-injection isolation, Gemini client failure modes, HTTP behaviour (422/415/400/405/429, headers, traversal), ICS output, and guards for accessibility, SVG sizes, and no blue/purple gradients.

## Layout

```
server.js            local entry
api/                 Vercel functions (thin wrappers over the same handler)
vercel.json          Vercel config + security headers
src/domain/          templates, validation, requirements, money, dates
src/agents/          mastermind, workhorse, devilsAdvocate, resilienceLab, orchestrator
src/llm/             Gemini client + advisor (sanitising layer)
src/server/          HTTP app + rate limiter
prompts/             four agent system prompts (mastermind, workhorse, devils-advocate, resilience)
public/              landing page (index.html), planner (app.html), CSS, ES modules, img/ SVGs
test/                node:test suites
```

Budget floors are planning-grade and expressed in INR, converted at indicative rates. See `PROMPTS.md` for the prompts used to build this.
