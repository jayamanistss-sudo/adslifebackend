import axios from 'axios';
import { Logger } from '@nestjs/common';

/**
 * Free-tier Gemini models, tried in order. 2.5 Flash "thinks" by default
 * (~10x slower, not needed for extraction), so it gets a zero thinking
 * budget; the -latest alias rejects that setting with a 400, so it's per
 * model.
 */
export const GEMINI_MODELS: { name: string; noThinking?: boolean }[] = [
  { name: 'gemini-2.5-flash-lite' },
  { name: 'gemini-flash-lite-latest' },
  { name: 'gemini-2.5-flash', noThinking: true },
];

export type GeminiPart =
  | { text: string }
  | { inline_data: { mime_type: string; data: string } };

const logger = new Logger('Gemini');

/**
 * Calls Gemini with a JSON response type and returns the parsed JSON.
 * Free-tier models answer "503 high demand" for minutes at a time, so an
 * overloaded, rate-limited, retired or timed-out model falls through to the
 * next one. 400 is retryable too: model aliases move to newer models that
 * may reject a setting the older one accepted. Auth errors (401/403) stop.
 */
export async function geminiJson(
  apiKey: string,
  parts: GeminiPart[],
  opts: { temperature?: number; timeoutMs?: number } = {},
): Promise<any> {
  let lastErr: unknown;
  for (const model of GEMINI_MODELS) {
    try {
      const res = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${model.name}:generateContent`,
        {
          contents: [{ parts }],
          generationConfig: {
            temperature: opts.temperature ?? 0.2,
            responseMimeType: 'application/json',
            ...(model.noThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          },
        },
        { timeout: opts.timeoutMs ?? 30000, headers: { 'x-goog-api-key': apiKey } },
      );
      const text = res.data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) throw new Error('empty Gemini response');
      return JSON.parse(text);
    } catch (e: any) {
      lastErr = e;
      const status = e.response?.status;
      const retryable = !status || [400, 404, 429].includes(status) || status >= 500;
      if (!retryable) throw e;
      logger.warn(`Gemini ${model.name} unavailable (${status ?? e.code ?? e.message}), trying next model`);
    }
  }
  throw lastErr;
}
