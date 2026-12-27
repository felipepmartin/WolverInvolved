/*
 * Claude, via the official Anthropic SDK. Replaces the C3 GenaiCore completion clients the original app used for
 * Maizy, outreach drafting, the tag review, and personal {matchReasons} lines.
 *
 * Credentials come from the environment the usual way (ANTHROPIC_API_KEY, or an `ant auth login` profile). Set
 * WOLVERINVOLVED_AI=off to run without AI: every AI feature then uses its non-AI fallback.
 */

import Anthropic from '@anthropic-ai/sdk';

export const MODEL = process.env.WOLVERINVOLVED_MODEL || 'claude-opus-5-5';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

let client = null;

export function aiEnabled() {
  return (process.env.WOLVERINVOLVED_AI || 'on').toLowerCase() !== 'off';
}

function anthropic() {
  if (!aiEnabled()) throw new Error('AI is turned off (WOLVERINVOLVED_AI=off).');
  if (!client) client = new Anthropic();
  return client;
}

/** Request fields shared by every call: the model, and a server-side fallback model if Claude declines a request. */
function base(maxTokens, effort) {
  return {
    model: MODEL,
    max_tokens: maxTokens,
    betas: [FALLBACK_BETA],
    fallbacks: 'default',
    output_config: { effort },
  };
}

function textOf(response) {
  return response.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
}

/** Readable reason an AI call failed, for logs and for Maizy's apology. */
export function describeAiError(err) {
  if (err instanceof Anthropic.AuthenticationError) return 'no valid Anthropic credentials (set ANTHROPIC_API_KEY or run `ant auth login`)';
  if (err instanceof Anthropic.PermissionDeniedError) return 'these Anthropic credentials may not use this model';
  if (err instanceof Anthropic.RateLimitError) return 'the Claude API rate limit was hit';
  if (err instanceof Anthropic.APIConnectionError) return 'the Claude API could not be reached';
  if (err instanceof Anthropic.APIError) return `the Claude API returned ${err.status}: ${err.message}`.replace(/\.+$/, '');
  const msg = (err?.message || String(err)).replace(/\.+$/, '');
  // The SDK throws a plain Error when it finds no credentials at all.
  if (/api ?key|auth|credential/i.test(msg)) return 'no Anthropic credentials found (set ANTHROPIC_API_KEY or run `ant auth login`)';
  return msg;
}

/**
 * One prompt in, one JSON object out, shaped by `schema` (a JSON Schema object with additionalProperties: false).
 * Throws when the call fails or Claude declines.
 */
export async function completeJson(prompt, schema, { maxTokens = 8000, effort = 'low' } = {}) {
  const params = base(maxTokens, effort);
  params.output_config.format = { type: 'json_schema', schema };
  const response = await anthropic().beta.messages.create({
    ...params,
    messages: [{ role: 'user', content: prompt }],
  });
  if (response.stop_reason === 'refusal') throw new Error('Claude declined this request.');
  if (response.stop_reason === 'max_tokens') throw new Error('The AI reply was cut off.');
  const text = textOf(response);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error(`The AI reply did not contain JSON: ${text.slice(0, 200)}`);
  return JSON.parse(text.slice(start, end + 1));
}

/** One turn of a tool-using conversation. Returns the raw response; the caller runs the tools and loops. */
export async function chatTurn({ system, messages, tools, maxTokens = 16000, effort = 'medium', toolChoiceNone = false }) {
  const params = { ...base(maxTokens, effort), system, messages };
  if (tools && tools.length) params.tools = tools;
  // On the last allowed round, keep the tool definitions (history has tool calls) but require a text answer.
  if (toolChoiceNone) params.tool_choice = { type: 'none' };
  return anthropic().beta.messages.create(params);
}

export { textOf };
