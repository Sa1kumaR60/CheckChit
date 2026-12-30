const axios = require('axios');

async function generate({
  systemPrompt,
  messages,
  timeoutMs = 12000,
  maxTokens = 500,
  httpClient = axios,
} = {}) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    const err = new Error('OPENAI_API_KEY is not configured');
    err.code = 'PROVIDER_UNCONFIGURED';
    throw err;
  }

  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';

  const formattedMessages = [
    { role: 'system', content: String(systemPrompt || '') },
    ...(Array.isArray(messages) ? messages : []).map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content || ''),
    })),
  ];

  const response = await httpClient.post(
    `${baseUrl}/chat/completions`,
    {
      model,
      messages: formattedMessages,
      temperature: 0.35,
      max_tokens: maxTokens,
    },
    {
      headers: { Authorization: `Bearer ${apiKey}` },
      timeout: timeoutMs,
    }
  );

  const text = response.data?.choices?.[0]?.message?.content;
  if (!text || !String(text).trim()) {
    throw new Error('Empty response from OpenAI');
  }

  const usage = response.data?.usage || {};
  return {
    text: String(text).trim(),
    usage: {
      promptTokens: Number(usage.prompt_tokens || 0),
      completionTokens: Number(usage.completion_tokens || 0),
    },
  };
}

module.exports = {
  name: 'openai',
  isConfigured: () => Boolean(process.env.OPENAI_API_KEY),
  generate,
};
