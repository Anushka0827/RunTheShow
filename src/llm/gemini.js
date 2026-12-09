/**
 * Minimal Gemini REST client (no SDK, no dependencies). The API key is only ever read from the environment
 * on the server and is sent in a header, never in a URL or to the browser.
 */
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

export function createGemini({ apiKey = process.env.GEMINI_API_KEY, model = process.env.GEMINI_MODEL || 'gemini-2.5-flash', timeoutMs = 6000, fetchImpl = fetch } = {}) {
  if (!apiKey) return { enabled: false, generateJSON: async () => null };

  return {
    enabled: true,
    /** @returns {Promise<object|null>} parsed JSON object, or null on ANY failure (callers fall back to rules). */
    async generateJSON(systemPrompt, payload, options = {}) {
      const callTimeout = Number.isFinite(options?.timeoutMs)
        ? Math.max(100, Math.min(timeoutMs, Math.round(options.timeoutMs)))
        : timeoutMs;
      const maxOutputTokens = Number.isFinite(options?.maxOutputTokens)
        ? Math.max(64, Math.min(2048, Math.round(options.maxOutputTokens)))
        : 700;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), callTimeout);
      try {
        const res = await fetchImpl(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: JSON.stringify(payload) }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.4, maxOutputTokens },
          }),
        });
        if (!res.ok) return null;
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (typeof text !== 'string') return null;
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
