import { createAdvisor } from './src/llm/advisor.js';
import { createGemini } from './src/llm/gemini.js';
import { createApp } from './src/server/app.js';

if (typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(); } catch { /* .env is optional */ }
}

const port = Number(process.env.PORT) || 8080;
const advisor = createAdvisor(createGemini());
const server = createApp({ advisor, trustProxy: process.env.TRUST_PROXY === '1' });

server.listen(port, () => {
  console.log(`Run of Show listening on :${port} (${advisor.enabled ? 'rules + Gemini' : 'rules engine only'})`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
