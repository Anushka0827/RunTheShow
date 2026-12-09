# Prompts

## Build prompts (human to AI coding assistant)

1. *Challenge brief:* "Build and deploy a web app where the user enters the event type, date, budget and number of guests, and three AI agents create a schedule, budget split and checklist. Mastermind breaks down and assigns the task; Workhorse completes each step; Devil's Advocate checks for mistakes and sends work back."
2. *Constraints given:* judged on uniqueness and ground-reality frontend UI/UX; avoid blue/purple gradients; scored on code quality, security, efficiency, testing, accessibility and problem-statement alignment.
3. *Design decisions that followed:* zero-dependency Node server; deterministic, testable agent rules so the Devil's Advocate's rejections are real; optional Gemini layer with sanitised output; strict CSP; accessible, call-sheet-style UI.
4. *v2 change request:* Add a scroll-story landing page (`/`) with original SVG illustrations, CSS scroll-driven reveals + `IntersectionObserver` fallback, workflow diagram, FAQ `<details>` accordion, and "Take a trial" CTA routing to `/app.html`; replace "Doors open" in the form with an optional 500-char free-text event description (`notes`) + `Other / custom` event type; add deterministic requirement extraction (`src/domain/requirements.js`), resource-aware catering/workstation sizing, 6 new Devil's Advocate checks, prompt-injection-safe `userNotes` JSON field for Gemini, and a "Resource plan" UI section.

## Runtime agent prompts (used when `GEMINI_API_KEY` is set)

- `prompts/mastermind.md`
- `prompts/workhorse.md`
- `prompts/devils-advocate.md`
