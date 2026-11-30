/* ============================================================
   妙蛙写作 · 模型主动发现
   参照 PI-Desktop 的 model-discovery：问服务商自己的 /models 端点，
   让用户从真实列表里挑，而不是手打模型 id。

   设计上的几条硬规矩（都是踩过/避过的坑）：
   - 只在配置 endpoint 的同源上带凭证，跳去别的域就拒绝
   - 重定向手动跟，最多 3 跳，且每跳都校验同源
   - 有超时，失败给一句话人话，不把整条链路拖死
   - 解析兼容三种外壳：{data:[]} / 裸数组 / {models:[]}（Google 风格）
   ============================================================ */
import { humanizeError } from './provider.js';
import { createHash } from 'node:crypto';
import { resolveMetadata } from './model-metadata.js';

const DISCOVERY_TIMEOUT_MS = 10000;
const MAX_MODELS = 500;
const MAX_REDIRECTS = 3;

/** baseUrl + 风格 → 模型列表地址 */
export function discoveryProbeUrl(baseUrl, apiStyle) {
  const base = String(baseUrl || '')
    .trim()
    .replace(/\/+$/, '');
  if (!base) return '';
  if (apiStyle === 'anthropic-messages') {
    // Anthropic 的 base 惯例不带 /v1，端点自己补
    return `${base.endsWith('/v1') ? base : base + '/v1'}/models`;
  }
  return `${base}/models`;
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function asRecord(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
}

function numOf(...candidates) {
  for (const c of candidates) {
    const n = typeof c === 'number' ? c : Number(c);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
}

/** 从一行的各种字段里尽力拿上下文窗口，拿不到就不猜 */
function reportedContextWindow(item) {
  return numOf(
    item?.contextWindow, item?.limit?.context, item?.limits?.context_window,
    item?.context_window,
    item?.context_length,
    item?.contextLength,
    item?.max_context_length,
    item?.inputTokenLimit,
    item?.input_token_limit,
    item?.top_provider?.context_length
  );
}

function reportedMaxTokens(item) {
  return numOf(
    item?.limit?.output, item?.limits?.max_output_tokens,
    item?.max_output_tokens,
    item?.maxOutputTokens,
    item?.max_tokens,
    item?.maxTokens,
    item?.outputTokenLimit,
    item?.output_token_limit,
    item?.top_provider?.max_completion_tokens
  );
}

/**
 * 把服务商的响应体变成统一的模型行。纯函数，好测。
 * @returns {{modelId:string, displayName:string, contextWindow?:number, maxTokens?:number, reasoning:boolean}[]}
 */
export function normalizeModelList(body, apiStyle) {
  const record = asRecord(body);

  // Google: { models: [ { name: "models/x", displayName, inputTokenLimit } ] }
  if (apiStyle === 'google-generative-ai' || apiStyle === 'google') {
    const models = Array.isArray(record?.models) ? record.models : [];
    return dedupeSort(
      models.flatMap((entry) => {
        const item = asRecord(entry);
        const raw = typeof item?.name === 'string' ? item.name : '';
        const modelId = raw.replace(/^models\//, '');
        if (!modelId) return [];
        return [
          {
            modelId,
            displayName: typeof item?.displayName === 'string' && item.displayName ? item.displayName : modelId,
            contextWindow: reportedContextWindow(item),
            maxTokens: reportedMaxTokens(item),
            reasoning: typeof item.reasoning === 'boolean' ? item.reasoning : undefined,
          },
        ];
      })
    );
  }

  // OpenAI / Anthropic / 各类网关：{ data: [...] }，也有直接给数组的
  const data = Array.isArray(record?.data)
    ? record.data
    : Array.isArray(body)
      ? body
      : Array.isArray(record?.models)
        ? record.models
        : [];

  return dedupeSort(
    data.flatMap((entry) => {
      const item = asRecord(entry);
      if (!item) return [];
      const modelId =
        typeof item.id === 'string'
          ? item.id
          : typeof item.model === 'string'
            ? item.model
            : typeof item.name === 'string'
              ? item.name
              : '';
      if (!modelId) return [];
      return [
        {
          modelId,
          displayName:
            typeof item.display_name === 'string'
              ? item.display_name
              : typeof item.displayName === 'string'
                ? item.displayName
                : typeof item.name === 'string' && item.name !== modelId
                  ? item.name
                  : modelId,
          contextWindow: reportedContextWindow(item),
          maxTokens: reportedMaxTokens(item),
          owner: typeof item.owned_by === 'string' ? item.owned_by : undefined,
          reasoning: typeof item.reasoning === 'boolean' ? item.reasoning : typeof item.capabilities?.reasoning === 'boolean' ? item.capabilities.reasoning : undefined,
        },
      ];
    })
  );
}

function dedupeSort(rows) {
  const seen = new Map();
  for (const r of rows) {
    if (!seen.has(r.modelId)) seen.set(r.modelId, r);
  }
  return [...seen.values()]
    .sort((a, b) => a.modelId.localeCompare(b.modelId))
    .slice(0, MAX_MODELS);
}

/**
 * 真正发一次模型列表请求。
 * @returns {Promise<{ok:true, models:Array, url:string} | {ok:false, error:string, url:string}>}
 */
export async function fetchModelList({ baseUrl, apiKey, apiStyle, timeoutMs = DISCOVERY_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const url = discoveryProbeUrl(baseUrl, apiStyle);
  if (!url) return { ok: false, error: '先填接口地址', url: '' };
  if (!apiKey) return { ok: false, error: '先填 API Key 才能拉模型列表', url };

  const allowOrigin = originOf(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers =
    apiStyle === 'anthropic-messages'
      ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
      : { authorization: `Bearer ${apiKey}` };

  try {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const res = await fetchImpl(current, {
        method: 'GET',
        headers: { ...headers, accept: 'application/json' },
        signal: controller.signal,
        redirect: 'manual',
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return { ok: false, error: '重定向没有目标地址', url: current };
        const next = new URL(location, current);
        // 凭证只能留在配置的源上
        if (allowOrigin && next.origin !== allowOrigin) {
          return { ok: false, error: '模型列表跳到了别的域名，已拒绝（凭证不外带）', url: next.toString() };
        }
        current = next.toString();
        continue;
      }

      if (res.status === 404) {
        return { ok: false, error: '这个地址没有 /models 端点，可以手动填模型 ID', url: current };
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, error: humanizeError(`${res.status}: ${text.slice(0, 300)}`), url: current };
      }

      const body = await res.json().catch(() => null);
      const models = normalizeModelList(body, apiStyle);
      if (!models.length) {
        return { ok: false, error: '端点返回了空列表', url: current };
      }
      return { ok: true, models, url: current };
    }
    return { ok: false, error: '重定向次数过多', url };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? '拉取模型列表超时' : err?.message || String(err);
    return { ok: false, error: humanizeError(msg), url };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- 缓存 ----------------
   同一 (origin + provider) 的列表缓存 10 分钟，
   避免每次打开选择器都打一次服务商。 */
const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map();

function cacheKey(settings, key) {
  const { baseUrl, apiStyle, providerId } = settings.model;
  return JSON.stringify([providerId, discoveryProbeUrl(baseUrl, apiStyle), apiStyle, createHash('sha256').update(key || '').digest('hex')]);
}

export function getCachedModels(settings, apiKey) {
  const key = cacheKey(settings, apiKey);
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return { models: hit.models, at: hit.at, stale: false };
}

export function setCachedModels(settings, models, apiKey) {
  if (cache.size >= 64) cache.delete(cache.keys().next().value);
  cache.set(
    cacheKey(settings, apiKey),
    { models, at: Date.now() }
  );
}

export function clearModelCache() {
  cache.clear();
}

/**
 * 给 UI 用：先给缓存，再决定要不要真请求。
 * @param force true 表示跳过缓存（用户点刷新）
 */
export async function discoverModels(settings, apiKey, { force = false, fetchImpl, metadata, catalogFetch } = {}) {
  if (!force) {
    const cached = getCachedModels(settings, apiKey);
    if (cached) return { ok: true, cached: true, models: cached.models, at: cached.at };
  }
  const r = await fetchModelList({
    baseUrl: settings.model.baseUrl,
    apiKey,
    apiStyle: settings.model.apiStyle,
    fetchImpl,
  });
  if (r.ok) {
    r.models = metadata ? await metadata.enrich(settings, apiKey, r.models, catalogFetch) : r.models.map(row => resolveMetadata(row, settings.model.providerId));
    setCachedModels(settings, r.models, apiKey);
  }
  return r;
}
