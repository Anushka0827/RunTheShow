/** Shared Vercel entry: one handler instance per warm function, reused by every /api route. */
import { createAdvisor } from '../src/llm/advisor.js';
import { createGemini } from '../src/llm/gemini.js';
import { createHandler } from '../src/server/app.js';

export default createHandler({ advisor: createAdvisor(createGemini()), trustProxy: true });
