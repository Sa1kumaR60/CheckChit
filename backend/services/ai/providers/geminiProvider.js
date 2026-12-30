const axios = require('axios');

async function generate({
  systemPrompt,
  messages,
  timeoutMs = 12000,
  maxTokens = 500,
  httpClient = axios,
} = {}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured');
    err.code = 'PROVIDER_UNCONFIGURED';
    throw err;
  }

  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const contents = (Array.isArray(messages) ? messages : []).map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: String(m.content || '') }],
  }));

  const response = await httpClient.post(
    url,
    {
      systemInstruction: { parts: [{ text: String(systemPrompt || '') }] },
      contents,
      generationConfig: {
        temperature: 0.35,
        maxOutputTokens: maxTokens,
      },
    },
    { timeout: timeoutMs }
  );

  const text = response.data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text || !String(text).trim()) {
    throw new Error('Empty response from Gemini');
  }

  const meta = response.data?.usageMetadata || {};
  return {
    text: String(text).trim(),
    usage: {
      promptTokens: Number(meta.promptTokenCount || 0),
      completionTokens: Number(meta.candidatesTokenCount || 0),
    },
  };
}

module.exports = {
  name: 'gemini',
  isConfigured: () => Boolean(process.env.GEMINI_API_KEY),
  generate,
};
