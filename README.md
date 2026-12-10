<div align="center">
  <img src="public/favicon.svg" alt="Run of Show logo" width="56" height="56" />
  <h1>Run of Show</h1>
  <p><strong>Three AI agents plan your event. One of them is paid to find fault.</strong></p>
  <p>
    <code>Node 22+</code> · <code>Zero Dependencies</code> · <code>56/56 Tests Passing</code> · <code>Strict CSP</code> · <code>MIT License</code>
  </p>
</div>

---

Enter an **event type** (or *Other / custom*), **date**, **budget**, **participant count**, and optional **plain-text notes** (English or Hinglish).  
Run of Show turns that brief into a **run-of-show schedule**, **exact-sum budget split**, **resource plan**, **dated checklist**, and **Resilience Lab report** — with a live war-room trace you can replay step by step.

## The Agent Trio & Workflow

<table>
  <tr>
    <td align="center" width="20%">
      <img src="public/img/brief.svg" alt="Event brief call sheet illustration" width="120" /><br />
      <strong>1. The Brief</strong><br />
      <sub>Validates inputs &amp; parses PCs, meals, duration, and flags.</sub>
    </td>
    <td align="center" width="20%">
      <img src="public/img/mastermind.svg" alt="Mastermind fanning out assignments" width="120" /><br />
      <strong>2. ◆ Mastermind</strong><br />
      <sub>Sets strategy, dependencies, constraints &amp; assignments.</sub>
    </td>
    <td align="center" width="20%">
      <img src="public/img/workhorse.svg" alt="Workhorse drafting schedule, budget, and checklist" width="120" /><br />
      <strong>3. ■ Workhorse</strong><br />
      <sub>Drafts schedule, budget, resource cards &amp; checklist; repairs blockers.</sub>
    </td>
    <td align="center" width="20%">
      <img src="public/img/devil.svg" alt="Devil's Advocate rejecting flawed draft" width="120" /><br />
      <strong>4. ▲ Devil's Advocate</strong><br />
      <sub>Runs 23 deterministic checks + optional AI audit; rejects real faults.</sub>
    </td>
    <td align="center" width="20%">
      <img src="public/img/plan.svg" alt="Approved plan with schedule, budget, checklist, and export" width="120" /><br />
      <strong>5. Verified Plan</strong><br />
      <sub>Independent <code>verifyPlan</code> gate, Resilience Lab &amp; <code>.ics</code> export.</sub>
    </td>
  </tr>
</table>

---

## System Architecture

```mermaid
flowchart LR
    U["Event Brief<br/>type · date · guests · budget · notes"] --> V["Validate &amp; Extract<br/>validate.js · requirements.js"]
    V --> M["◆ Mastermind<br/>strategy · dependencies · assignments"]
    M --> W["■ Workhorse<br/>schedule · budget · resources · checklist"]
    W --> D["▲ Devil's Advocate<br/>23 deterministic checks + optional Gemini audit"]
    D -- "Blockers found<br/>(max 3 rounds)" --> R["◆ Re-assign &amp; ■ Targeted Repair"]
    R --> W
    D -- "No blockers or<br/>round 3 reached" --> G["Final Gate: verifyPlan<br/>schema + rule verification"]
    G --> L["Event Resilience Lab<br/>read-only disruption simulations"]
    L --> OUT["Verified Output + War-Room Trace<br/>schedule · budget · resources · checklist · .ics"]
```

### Hybrid Intelligence Boundary

| Layer | Responsibility | Guarantee |
|---|---|---|
| **Deterministic Core** (`src/domain/`, `src/agents/`) | Largest-remainder budget conservation, 23 audit checks, dependency ordering, resource sizing, `verifyPlan`, Resilience Lab math | Fast (`<1ms` locally), repeatable, never hallucinates arithmetic |
| **Optional Gemini Layer** (`src/llm/`) | Advisory priorities, extra tasks, resource notes, audit observations, resilience recovery tips (`GEMINI_API_KEY`) | Strict JSON-only `userNotes` boundary, schema-sanitised, `12s` run budget + fast-fail circuit breaker |

---

## Quick Start

```bash
npm start                        # Start local server at http://localhost:8080
npm test                         # Run 56 unit, agent, security & HTTP tests
GEMINI_API_KEY=... npm start     # Optional: enable Gemini advisor (GEMINI_MODEL optional)
```

---

## Stress-Tested Scenarios

| Scenario | Key Catch by ▲ Devil's Advocate | Resolution &amp; Outcome |
|---|---|---|
| **Impossible budget** (`400` guests, `₹50,000`, `400 laptops`) | `CONTINGENCY_LOW`, `CATERING_BELOW_FLOOR`, `WIFI_CAPACITY`, `SETUP_TIME`, `REQUIREMENT_UNFUNDED` | Rebalanced to floors, schedule/tasks repaired, unfixable shortfall surfaced as **accepted risk** (`23/23` checks) |
| **24h Mega-Hackathon** (`1,500` guests, `₹35L`, `1500 PCs`) | `POWER_CAPACITY`, `WIFI_CAPACITY`, `CROWD_SAFETY`, `CATERING_THROUGHPUT`, `SETUP_TIME` | Expanded setup, meal waves &amp; checklist; conserved `₹35,00,000` across `3` rounds (`approved_with_risks`) |
| **Last-minute event** (`tomorrow`, `60` guests) | `CHECKLIST_PAST_DUE`, `CONTINGENCY_LOW`, `BUDGET_LINK_MISSING` | Overdue tasks compressed into achievable window (`RUSH`) with dependencies intact |
| **Disruption simulation** (*Event Resilience Lab*) | Post-verification stress tests (`+20%` surge, power/Wi-Fi drop, `45m` slip, crew loss) | Computes deterministic budget/time deltas &amp; recovery steps without mutating the verified baseline |

---

## Architecture & Engineering Details

<details>
<summary><strong>Repository Layout</strong> (zero npm dependencies, Vercel &amp; Docker ready)</summary>

```text
server.js            Local Node HTTP entrypoint (:8080)
api/                 Vercel serverless wrappers (health, event-types, plan)
vercel.json          Static public/ output + CSP & security headers
src/domain/          Templates, validation, English/Hinglish requirement parser, money, UTC time
src/agents/          mastermind, workhorse, resources, devilsAdvocate, resilienceLab, orchestrator
src/llm/             Minimal fetch Gemini client + schema-sanitising advisor with circuit breaker
src/server/          HTTP router, ETag static file server, IP rate limiter
prompts/             System prompts (mastermind, workhorse, devils-advocate, resilience)
public/              Editorial landing page (index.html), planner (app.html), CSS, ES modules, SVGs
test/                56 node:test specs (agents, requirements, llm, validate, server, frontend)
```

</details>

<details>
<summary><strong>Security, Efficiency &amp; Accessibility Notes</strong></summary>

- **Security:** Strict CSP (`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:`), `nosniff`, `no-referrer`, COOP/CORP, allow-list validation, `4 KB` JSON body cap, rate limiting (`429` + `Retry-After`), path-traversal guard, server-side `x-goog-api-key` header, `textContent`-only DOM rendering, and non-root `Dockerfile`.
- **Efficiency:** Sub-millisecond deterministic planning, pre-compiled requirement regexes, single-pass Resilience Lab snapshots, slim `sharedState`, `ETag` / `304 Not Modified` static caching, and per-run Gemini outage fast-fail (`1` call instead of `4` on upstream failure).
- **Accessibility:** Semantic landmarks, single `<h1>` per page, skip link, labelled fields with `aria-describedby` errors, `aria-live` war-room narration, `44px` touch targets, `prefers-reduced-motion`, forced-colors support, and zero color-only indicators.

</details>

<details>
<summary><strong>Deploy on Vercel (Free Tier)</strong></summary>

```bash
npm i -g vercel
vercel login
vercel --prod        # Framework preset: Other (vercel.json configures output & headers)
```

Or import the GitHub repo at **vercel.com/new** (Framework preset: **Other**). Add `GEMINI_API_KEY` (and optionally `GEMINI_MODEL`) under **Project Settings → Environment Variables** to enable the AI advisor layer.

</details>

---

**Built by:** Anushka Nitin Ugle · MIT World Peace University, Pune *(PromptWars × Syntax Squad)*  
**License:** [MIT](LICENSE) · See [PROMPTS.md](PROMPTS.md) for agent & build prompts.
