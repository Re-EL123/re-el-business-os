import { env } from '../core/env.js';

export type AiProviderKey = 'openai' | 'anthropic' | 'google' | 'openai_compatible';

export interface AiToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}

export interface AiCompletion {
  content: string;
  toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  usage: { inputTokens: number; outputTokens: number };
  model: string;
  provider: AiProviderKey;
  raw?: unknown;
}

export interface AiStatus {
  configured: boolean;
  provider: AiProviderKey | null;
  model: string | null;
  availableProviders: AiProviderKey[];
  missing: string[];
}

function providerKey(provider: AiProviderKey): string {
  switch (provider) {
    case 'openai': return env('OPENAI_API_KEY');
    case 'anthropic': return env('ANTHROPIC_API_KEY');
    case 'google': return env('GOOGLE_AI_API_KEY') || env('GEMINI_API_KEY');
    case 'openai_compatible': return env('OPENAI_COMPATIBLE_BASE_URL') && (env('OPENAI_COMPATIBLE_API_KEY') || 'none') ? (env('OPENAI_COMPATIBLE_API_KEY') || 'none') : '';
  }
}

function defaultModel(provider: AiProviderKey): string {
  if (provider === 'openai') return env('OPENAI_MODEL', env('AI_MODEL', 'gpt-4o-mini'));
  if (provider === 'anthropic') return env('ANTHROPIC_MODEL', env('AI_MODEL', 'claude-3-5-sonnet-latest'));
  if (provider === 'google') return env('GOOGLE_AI_MODEL', env('AI_MODEL', 'gemini-2.0-flash'));
  return env('OPENAI_COMPATIBLE_MODEL', env('AI_MODEL', 'default'));
}

export function aiStatus(): AiStatus {
  const all: AiProviderKey[] = ['openai', 'anthropic', 'google', 'openai_compatible'];
  const available = all.filter((p) => Boolean(providerKey(p)));
  const requested = env('AI_PROVIDER').toLowerCase() as AiProviderKey;
  const missing: string[] = [];
  if (available.length === 0) missing.push('OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_AI_API_KEY', 'OPENAI_COMPATIBLE_BASE_URL + OPENAI_COMPATIBLE_API_KEY');
  if (env('AI_PROVIDER') && !available.includes(requested)) missing.push(`AI_PROVIDER="${env('AI_PROVIDER')}" has no matching API key`);
  const provider = available.includes(requested) ? requested : (available[0] ?? null);
  return {
    configured: Boolean(provider) && !(env('AI_PROVIDER') && !available.includes(requested)),
    provider, model: provider ? defaultModel(provider) : null, availableProviders: available, missing,
  };
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw === 'string' && raw.trim()) {
    try { return JSON.parse(raw); } catch { return {}; }
  }
  return {};
}

export async function chatCompletion(input: {
  messages: AiMessage[];
  tools?: AiToolDef[];
  temperature?: number;
  maxTokens?: number;
  model?: string;
  provider?: AiProviderKey;
}): Promise<AiCompletion> {
  const status = aiStatus();
  const provider = input.provider ?? status.provider;
  if (!provider || !providerKey(provider)) {
    throw new Error(`AI provider is not configured (${status.missing.join(', ')})`);
  }
  const model = input.model || defaultModel(provider);
  const tools = input.tools ?? [];
  const temperature = input.temperature ?? 0.2;
  const maxTokens = input.maxTokens ?? 1500;

  if (provider === 'openai' || provider === 'openai_compatible') {
    const base = provider === 'openai' ? env('OPENAI_BASE_URL', 'https://api.openai.com/v1') : env('OPENAI_COMPATIBLE_BASE_URL').replace(/\/$/, '');
    const key = providerKey(provider);
    const messages = input.messages.map((m) => {
      if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
      if (m.role === 'assistant' && m.toolCalls?.length) {
        return { role: 'assistant', content: m.content || null, tool_calls: m.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.arguments) } })) };
      }
      return { role: m.role, content: m.content };
    });
    const body: Record<string, unknown> = { model, messages, temperature, max_tokens: maxTokens };
    if (tools.length) {
      body.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
      body.tool_choice = 'auto';
    }
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `AI provider error (HTTP ${res.status})`);
    const msg = data?.choices?.[0]?.message ?? {};
    const toolCalls = (msg.tool_calls ?? []).map((tc: any) => ({ id: tc.id || crypto.randomUUID(), name: tc.function?.name, arguments: parseArgs(tc.function?.arguments) }));
    return {
      content: typeof msg.content === 'string' ? msg.content : '',
      toolCalls,
      usage: { inputTokens: data?.usage?.prompt_tokens ?? 0, outputTokens: data?.usage?.completion_tokens ?? 0 },
      model, provider, raw: data,
    };
  }

  if (provider === 'anthropic') {
    const system = input.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const msgs: any[] = [];
    for (const m of input.messages) {
      if (m.role === 'system') continue;
      if (m.role === 'tool') {
        msgs.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content }] });
      } else if (m.role === 'assistant' && m.toolCalls?.length) {
        const content: any[] = [];
        if (m.content) content.push({ type: 'text', text: m.content });
        for (const tc of m.toolCalls) content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments });
        msgs.push({ role: 'assistant', content });
      } else {
        msgs.push({ role: m.role, content: m.content });
      }
    }
    // Anthropic requires alternating user/assistant turns starting with user; merge consecutive same-role string messages.
    const merged: any[] = [];
    for (const m of msgs) {
      const last = merged[merged.length - 1];
      if (last && last.role === m.role && typeof last.content === 'string' && typeof m.content === 'string') last.content = `${last.content}\n\n${m.content}`;
      else merged.push({ ...m });
    }
    const body: Record<string, unknown> = { model, max_tokens: maxTokens, temperature, messages: merged };
    if (system) body.system = system;
    if (tools.length) body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': providerKey(provider), 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `Anthropic error (HTTP ${res.status})`);
    let content = '';
    const toolCalls: AiCompletion['toolCalls'] = [];
    for (const block of data?.content ?? []) {
      if (block.type === 'text') content += block.text ?? '';
      else if (block.type === 'tool_use') toolCalls.push({ id: block.id, name: block.name, arguments: parseArgs(block.input) });
    }
    return {
      content, toolCalls,
      usage: { inputTokens: data?.usage?.input_tokens ?? 0, outputTokens: data?.usage?.output_tokens ?? 0 },
      model, provider, raw: data,
    };
  }

  // Google Gemini
  const system = input.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents: any[] = [];
  for (const m of input.messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      contents.push({ role: 'user', parts: [{ functionResponse: { name: m.toolName || 'tool', response: { result: m.content } } }] });
    } else if (m.role === 'assistant' && m.toolCalls?.length) {
      const parts: any[] = [];
      if (m.content) parts.push({ text: m.content });
      for (const tc of m.toolCalls) parts.push({ functionCall: { name: tc.name, args: tc.arguments } });
      contents.push({ role: 'model', parts });
    } else {
      contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] });
    }
  }
  const body: Record<string, unknown> = {
    contents,
    generationConfig: { temperature, maxOutputTokens: maxTokens },
  };
  if (system) body.system_instruction = { parts: [{ text: system }] };
  if (tools.length) {
    body.tools = [{ function_declarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }];
  }
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(providerKey(provider))}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `Google AI error (HTTP ${res.status})`);
  let content = '';
  const toolCalls: AiCompletion['toolCalls'] = [];
  for (const part of data?.candidates?.[0]?.content?.parts ?? []) {
    if (part.text) content += part.text;
    if (part.functionCall) toolCalls.push({ id: crypto.randomUUID(), name: part.functionCall.name, arguments: parseArgs(part.functionCall.args) });
  }
  return {
    content, toolCalls,
    usage: { inputTokens: data?.usageMetadata?.promptTokenCount ?? 0, outputTokens: data?.usageMetadata?.candidatesTokenCount ?? 0 },
    model, provider, raw: data,
  };
}

/** Rough cost estimate for reporting only (provider billing is authoritative). */
export function estimateCost(provider: AiProviderKey, inputTokens: number, outputTokens: number): number {
  const rates: Record<AiProviderKey, [number, number]> = {
    openai: [0.15, 0.6], anthropic: [3, 15], google: [0.1, 0.4], openai_compatible: [0, 0],
  };
  const [inRate, outRate] = rates[provider] ?? [0, 0];
  return Math.round(((inputTokens / 1_000_000) * inRate + (outputTokens / 1_000_000) * outRate) * 1_000_000) / 1_000_000;
}
