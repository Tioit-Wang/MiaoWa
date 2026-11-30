/* ============================================================
   妙蛙写作 · 模型运行时
   参照 PI-Desktop 的 provider-binding：把「一行 provider 配置」
   组装成 pi-ai 的 Models 集合，供 Agent / 工具调用使用。
   ============================================================ */
import { createModels, createProvider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { PROVIDER_PRESETS, envApiKey } from '../settings.js';
import { resolveMetadata } from './model-metadata.js';

/** 没有联网能力时也要能算出成本/上下文，给一套保守默认 */
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function presetFor(providerId) {
  return PROVIDER_PRESETS[providerId] || PROVIDER_PRESETS.deepseek;
}

/** 线协议：优先用设置里的 apiStyle（用户可对自定义网关指定），否则退回预设 */
function styleFor(settings) {
  const explicit = settings?.model?.apiStyle;
  if (['openai-completions', 'openai-responses', 'anthropic-messages'].includes(explicit)) return explicit;
  return presetFor(settings?.model?.providerId).api;
}

function apiFor(apiStyle) {
  if (apiStyle === 'openai-responses') return { api: apiStyle, streams: openAIResponsesApi };
  return apiStyle === 'anthropic-messages'
    ? { api: 'anthropic-messages', streams: () => anthropicMessagesApi() }
    : { api: 'openai-completions', streams: () => openAICompletionsApi() };
}

/**
 * 组装一个 pi-ai 模型对象。
 * 用户可能自己填了模型 id（比如 deepseek-v3.2、自建网关的别名），
 * 所以不在预设里时用 provider 预设的默认值兜底。
 */
function buildModel(settings) {
  const { providerId, modelId, baseUrl } = settings.model;
  const preset = presetFor(providerId);
  const { api } = apiFor(styleFor(settings));
  if (!modelId?.trim()) throw new Error('请填写模型 ID 或从服务商列表中选择。');
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) throw new Error('请填写有效的模型接口地址（Base URL）。');
  const meta = settings.modelMetadata || resolveMetadata({ modelId }, providerId);

  return {
    id: modelId,
    name: meta.displayName || meta.name || modelId,
    api,
    provider: settings.model.profileId || providerId,
    baseUrl: baseUrl || preset.baseUrl,
    reasoning: !!meta.reasoning,
    thinkingLevelMap: meta.thinkingLevelMap,
    input: ['text'],
    cost: ZERO_COST,
    contextWindow: meta.contextWindow || 128000,
    maxTokens: meta.maxTokens,
  };
}

/** 当前设置对应的 provider 是否可用（有 key） */
export function resolveApiKey(settings) {
  return settings.model.apiKey || envApiKey(settings.model.providerId, settings.model.baseUrl);
}

/**
 * 建 pi-ai Models 集合。key 直连，不用 models.json / OAuth，
 * 所以 authContext 全部返回空，避免去读用户的全局配置。
 *
 * 两个 pi-ai 的硬约束，踩过才知道：
 * 1. ProviderAuth.apiKey 不是裸字符串，而是 { name, resolve() }，
 *    resolve 返回的 { apiKey } 会被 applyAuth 直接当成 resolution.auth，
 *    所以这里必须返回完整的 { auth: { apiKey } } 形状，否则内部读到 undefined.baseUrl。
 * 2. 传给 stream* 的 model 必须是从 registry 里取回来的实例，
 *    因为 pi-ai 用 model.provider 去 providers 表里查。
 */
export function createModelRegistry(settings, apiKey) {
  const providerId = settings.model.profileId || settings.model.providerId || 'deepseek';
  const preset = presetFor(settings.model.providerId);
  const { api, streams } = apiFor(styleFor(settings));
  const model = buildModel(settings);
  let currentKey = apiKey;

  const models = createModels({
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  models.setProvider(
    createProvider({
      id: providerId,
      name: preset.label,
      baseUrl: model.baseUrl,
      auth: {
        apiKey: {
          name: `${preset.label} API Key`,
          // getAuth 把这里的返回值直接当作 resolution，再取 .auth，
          // 所以必须包一层 auth；缺了它 pi-ai 会在 applyAuth 里炸。
          resolve: async () =>
            currentKey ? { auth: { apiKey: currentKey, baseUrl: model.baseUrl } } : undefined,
        },
      },
      api: streams(),
      models: [{ ...model, api }],
    })
  );

  const registered = models.getModel(providerId, model.id);
  if (!registered) throw new Error(`模型注册失败：${providerId}/${model.id}`);

  /** 会话中途换 key（设置里改了 key 之后） */
  const setApiKey = (next) => {
    currentKey = next;
  };

  return { models, model: registered, providerId, setApiKey };
}

/** 给 ai:test 用的轻量探活：发一条最短消息，只看事件类型 */
export async function testConnection(settings, apiKey, { timeoutMs = 25000, fetchImpl } = {}) {
  if (!apiKey) return { ok: false, error: '未配置 API Key' };
  let ctx;
  try {
    ctx = createModelRegistry(settings, apiKey);
  } catch (err) {
    return { ok: false, error: humanizeError(err?.message || String(err)) };
  }
  const { models, model } = ctx;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const stream = models.streamSimple(
      model,
      { messages: [{ role: 'user', content: 'ping' }] },
      { apiKey, maxTokens: 64, signal: controller.signal, fetch: fetchImpl }
    );
    let sawText = false;
    let errorText = '';
    for await (const ev of stream) {
      if (ev.type === 'text_delta' && ev.delta) sawText = true;
      if (ev.type === 'done' && ev.message?.errorMessage) errorText = ev.message.errorMessage;
      if (ev.type === 'error') {
        errorText =
          ev.error?.errorMessage ||
          ev.error?.message ||
          (typeof ev.error === 'string' ? ev.error : JSON.stringify(ev.error || {}).slice(0, 300));
      }
      if (sawText || errorText) break;
    }
    if (errorText) return { ok: false, error: humanizeError(errorText) };
    if (!sawText) return { ok: false, error: '模型没有返回内容（连通，但没收到文本）' };
    return { ok: true, model: model.id, provider: model.provider };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? '连接超时' : err?.message || String(err);
    return { ok: false, error: humanizeError(msg) };
  } finally {
    controller.abort();
    clearTimeout(timer);
  }
}

/** 把常见的上游错误翻成人话。顺序有讲究：余额/额度的正文里也带 403/429，得先判。 */
export function humanizeError(msg) {
  const text = String(msg || '');
  if (/\bERR_HTTP2_PROTOCOL_ERROR\b/i.test(text))
    return 'HTTP/2 传输中断（ERR_HTTP2_PROTOCOL_ERROR）。请对照运行日志检查代理或模型网关；重试前先确认工具是否已执行。';
  if (/insufficient|balance|quota|exceeded your current quota|insufficient_quota|余额|额度/i.test(text))
    return '账户余额不足或额度用尽，请到服务商后台充值';
  if (/401|unauthorized|invalid.*api.*key|incorrect api key|auth.*fail/i.test(text)) return 'API Key 无效或已过期（401）';
  if (/403|forbidden|no access|not allowed/i.test(text)) return '没有访问该模型的权限（403）';
  if (/404|not found|model.*does not exist|unknown model/i.test(text)) return '接口地址或模型名不存在（404），检查 Base URL 与模型 ID';
  if (/429|rate limit|too many requests/i.test(text)) return '请求太频繁（429），稍后再试';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(text)) return '域名解析失败，检查网络或代理设置';
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|socket hang up/i.test(text)) return '连接被拒绝或超时，检查网络或代理设置';
  if (/context.*length|too many tokens|maximum context/i.test(text)) return '上下文超出模型上限，换更短的引用或更大的模型';
  return text.slice(0, 400) || '未知错误';
}
