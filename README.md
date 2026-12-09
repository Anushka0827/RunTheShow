# Run of Show

**Three AI agents plan your event. One of them is paid to find fault.**

Enter event type (or **Other / custom**), date, budget, participant count, and optional plain-text notes. A crew of three agents produces a **run-of-show schedule**, a **budget split**, a **resource plan**, and a **countdown checklist** with transparent assumptions and replayable review trace.

| Agent | Job | Where |
|---|---|---|
| ◆ **Mastermind** | Reads the brief, derives context & strategy (`posture`, `dependencies`, `constraints`, `watchouts`), breaks the job into assignments, and **re-assigns** targeted fixes when rejected. | `src/agents/mastermind.js`, `src/agents/orchestrator.js` |
| ■ **Workhorse** | Executes Mastermind's strategy & assignments: drafts schedule, budget, resources, and checklist, records assumptions, and applies targeted repairs with `addressedIssues` provenance. | `src/agents/workhorse.js`, `src/domain/` |
| ▲ **Devil's Advocate** | 23 explicit checks across deliverables (arithmetic, overlaps, dependencies, crowd safety, outdoor weather, power load, Wi-Fi density, catering throughput, setup windows) plus an optional Gemini audit; runs a separate independent verification pass after repairs. | `src/agents/devilsAdvocate.js`, `src/agents/orchestrator.js` |

The loop (`src/agents/orchestrator.js`) is bounded to 3 rounds, runs a final independent `verifyPlan` gate (`verified` / `verified_with_warnings` / `not_verified`), records a replayable war-room trace, and never mutates the verified baseline while running the disruption resilience lab.

## What makes it different

- **The rejections are real.** The Workhorse's first draft is a fast template pass. The Devil's Advocate then catches genuine problems from your inputs: contingency under 10%, food under the per-head floor, schedule overlaps, weak links from budget to checklist, and late checklist tasks.
- **It tells you when the plan cannot work.** If the budget cannot satisfy the food floor even after every other line is squeezed, the app does not pretend. It reports an *accepted risk* that needs human approval instead of hiding the constraint.
- **Ground-reality details:** overdue tasks are pulled into the next 7 days (critical first) and marked RUSH, late finishes are flagged against noise curfews, check-in bottlenecks are flagged, money is converted from source currency to INR with visible indicative rates, and the 24-hour hackathon case can expose power/catering risks.
- **Gemini is optional and fenced.** With `GEMINI_API_KEY` set, each agent also asks Gemini (Mastermind: priorities and watch-outs; Workhorse: up to 4 event-specific extra tasks and optional resources; Devil's Advocate: advisory audit). Sanitised inputs and deterministic fallbacks remain in place.
- **Frontend:** scrolling editorial landing page (`/` with original inline SVGs in `public/img/`, CSS scroll-driven reveals + `IntersectionObserver` fallback, native `<details>` FAQ) leading via **Create a plan** to `/app.html`.

## System Architecture

```mermaid
flowchart LR
    U[User] --> FE[Browser UI]
    FE -->|Static HTML / CSS / JS| S[Node.js HTTP Server]

    subgraph Server["Server Layer"]
        S --> H[Request Handler]
        H --> V[Input Validation]
        V --> R[Rate Limiter]
        R --> O[Planning Orchestrator]
    end

    subgraph Planning["Planning Engine"]
        O --> M[Mastermind]
        M --> W[Workhorse]
        W --> D[Devil's Advocate]
        D -->|Blockers found| M
        D -->|Verified result| RL[Resilience Lab]
    end

    subgraph Services["Domain and LLM Services"]
        O --> DOM[Requirements, Budget, Time, Validation]
        O --> AD[Optional Gemini Advisor]
        AD --> P[Agent Prompt Templates]
    end

    O -->|Schedule, budget, checklist, risks| H
    H --> FE
```

### Core Components

| Component | Responsibility |
|---|---|
| `public/` | Landing page, planner interface, styles, SVG assets, and browser-side JavaScript |
| `src/server/app.js` | HTTP routing, static-file serving, request validation, rate limiting, and API responses |
| `src/agents/` | Agent orchestration and event planning deliverables |
| `src/domain/` | Shared configuration, requirements extraction, validation, date, and budget logic |
| `src/llm/` | Optional Gemini integration and response sanitisation |
| `prompts/` | System prompts for each planning agent |
| `api/` | Vercel-compatible wrappers around the shared HTTP handler |
| `test/` | Unit and integration tests using Node.js `node:test` |

### Planning Flow

1. The browser submits an event brief through `POST /api/plan`.
2. The server validates the request and applies the in-memory rate limit.
3. **Mastermind** derives context and assigns planning work.
4. **Workhorse** creates the schedule, budget, resources, and checklist.
5. **Devil's Advocate** audits the deliverables using deterministic rules and optional Gemini analysis.
6. Blocking issues are returned to the orchestrator and reassigned for revision.
7. The bounded review loop ends after a maximum of three rounds.
8. `verifyPlan` produces a final `verified`, `verified_with_warnings`, or `not_verified` result.
9. The **Resilience Lab** runs disruption scenarios against the completed plan.

### Deployment

- **Local:** `server.js` creates the Node.js HTTP server.
- **Vercel:** `public/` is served statically; `api/*.js` exposes serverless API routes using the shared application handler.
- **Docker:** `Dockerfile` supports deployment to container platforms.
- **Optional AI:** Gemini is enabled through `GEMINI_API_KEY`; the rules engine remains fully functional without it.

## Run it

```bash
npm start            # http://localhost:8080  (Node 20+, zero dependencies)
npm test             # 53 tests, node:test
GEMINI_API_KEY=... npm start   # optional AI layer; GEMINI_MODEL overrides the model
```

## Demonstration Scenarios (Recorded Test Evidence)

| Scenario | Input | Initial blockers caught | Correction applied | Final verdict |
|---|---|---|---|---|
| 1. Impossible budget | Hackathon, 400 guests, ₹50,000, `2 meals, 400 laptops` | `CONTINGENCY_LOW`, `CATERING_BELOW_FLOOR`, `SCHEDULE_OVERLAP`, `BUDGET_LINK_MISSING`, `WIFI_CAPACITY`, `CATERING_LINK_MISSING` | Rebuilt budget/schedule/checklist, moved 400 laptop positions, squeezed every flexible line, but still reported the unavoidable catering gap | `unresolved`: 400 guests cannot be catered within ₹50k |
| 2. Complex hackathon | Hackathon, 400 guests, ₹12,00,000, `400 laptops, charging, wifi, 2 meals and snacks, 24-hour run` | `CONTINGENCY_LOW`, `SCHEDULE_OVERLAP`, `BUDGET_LINK_MISSING`, `POWER_CAPACITY`, `WIFI_CAPACITY`, `CATERING_LINK_MISSING` | Tightened overlap, allocated ₹1.2L contingency, corrected 80/20 power split, Wi-Fi 10 Mbps/guest target, 2-meal + snack links | `approved` |
| 3. Last-minute event | Corporate offsite, 60 guests, ₹4,00,000, tomorrow (`2026-12-10`) | `CONTINGENCY_LOW`, `CHECKLIST_PAST_DUE`, `BUDGET_LINK_MISSING` | Overdue tasks compressed into achievable 7-day rush sequence, contingency raised, checklist/budget cross-links added | `approved_with_risks` |
| 4. Agent disagreement & repair | Hackathon, 1,500 guests, ₹35,00,000, `1500 PCs, 24-hour, meals and snacks` | `CONTINGENCY_LOW`, `SCHEDULE_OVERLAP`, `BUDGET_LINK_MISSING`, `POWER_CAPACITY`, `WIFI_CAPACITY`, `CATERING_LINK_MISSING` | Agent trace recorded 4 agent disagreements, targeted Workhorse repairs, and 7 independent final checks | `approved` |
| 5. Unfixable constraint | Hackathon, 400 guests, ₹1,50,000, in 10 days | `CONTINGENCY_LOW`, `CATERING_BELOW_FLOOR`, `SCHEDULE_OVERLAP`, `CHECKLIST_PAST_DUE`, `BUDGET_LINK_MISSING` | Donors squashed nonessential lines, but did not fabricate food budget; pacing/contingency accepted as risks | `approved_with_risks` |
| 6. Disruption resilience (Resilience Lab) | Verified 400-laptop 24h hackathon (`₹12,00,000`) | Post-verification simulations: +20% attendance, 25% power/Wi-Fi drop, 45m program slip, 45m vendor delay | Baseline stays unchanged; resilience lab reports mitigations, fallout and stop-loss triggers | `approved` baseline, with resilience scenarios |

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

- **Security:** strict CSP (`default-src 'none'`, no inline script or style), `nosniff`, `no-referrer`, COOP/CORP, input validation with allow-lists (no free text reaches the model), 2 KB body cap, prototype-key checks, and per-IP rate limiting.
- **Efficiency:** no dependencies, no build step, the whole plan is computed in a few milliseconds; static assets are cacheable.
- **Accessibility:** semantic landmarks, labelled fields with `aria-describedby` error slots and focus-to-first-error, polite live region narrating the agents, skip link, visible focus ring, 44px touch targets.
- **Testing:** validation (incl. prototype-key injection and 500-char notes cap), deterministic requirement extraction (`extractRequirements` with English/Hinglish/XSS/cap tests), every event type, the full 3-round agent loop, and the Gemini fallback paths.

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
