/* ============================================================
   妙蛙写作 · 纯文本流式调用
   给「划词改进 / 灵感会」用：单轮、无工具、不写书稿。
   与 Agent 会话完全分开：不进会话历史、不占书库锁。
   ============================================================ */
import { createModelRegistry, resolveApiKey, humanizeError } from './provider.js';
import { getCachedModels } from './discovery.js';

// 每个 kind 一层薄约束；具体任务文本由渲染层给出
const KINDS = {
  rewrite: '你在做小说局部改写。只输出替换后的正文本身。',
  brainstorm: '你在和小说的作者一起构思。给出清晰、可直接采用的思路，不要复述问题。',
  followup: '你在沿一条已有的构思继续深聊。紧扣那条回答，不要另起炉灶。',
};

const TIMEOUT_MS = 120000;

export function createTextRunner({ metadata, settingsFor, fetchFor }) {
  /** 返回 { on(fn), abort() }，事件为 {type:'delta'|'done'|'error', text?, error?} */
  return function stream({ kind = 'rewrite', model = '', profileId = '', prompt = '' } = {}) {
    const listeners = new Set();
    let cancelled = false;
    const controller = new AbortController();
    const emit = (ev) => { if (cancelled) return; for (const fn of listeners) { try { fn(ev); } catch {} } };

    const run = async () => {
      const settings = settingsFor();
      let provider = null;
      for (const p of settings.providers || []) {
        if (p.enabled === false || (profileId && p.id !== profileId)) continue;
        if ((p.models || []).some((m) => m.id === model)) { provider = p; break; }
      }
      if (!provider) throw new Error('找不到所选模型，请先在设置里确认它仍然启用。');
      const draft = settingsFor({ profileId: provider.id, modelId: model });
      const apiKey = resolveApiKey(draft);
      if (!apiKey) throw new Error('还没有配置这个服务商的 API Key。');
      const row = getCachedModels(draft, apiKey)?.models?.find((m) => m.modelId === model) || metadata?.selected(draft, apiKey);
      const { models, model: bound } = createModelRegistry({ ...draft, modelMetadata: row }, apiKey);
      const system = (Object.hasOwn(KINDS, kind) ? KINDS[kind] + '\n' : '') + '用简体中文。不要输出与正文无关的客套话。';
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const stream = models.streamSimple(
          bound,
          { systemPrompt: system, messages: [{ role: 'user', content: String(prompt || '') }] },
          { apiKey, maxTokens: Math.min(bound.maxTokens || 4096, settings.model.maxTokens || 4096), temperature: settings.model.temperature, signal: controller.signal, fetch: fetchFor() }
        );
        let text = '';
        let failure = '';
        for await (const ev of stream) {
          if (cancelled) return;
          if (ev.type === 'text_delta' && ev.delta) { text += ev.delta; emit({ type: 'delta', text: ev.delta }); }
          else if (ev.type === 'error') failure = ev.error?.errorMessage || ev.error?.message || (typeof ev.error === 'string' ? ev.error : '模型返回错误');
          else if (ev.type === 'done' && ev.message?.errorMessage) failure = ev.message.errorMessage;
        }
        if (controller.signal.aborted && !cancelled) throw new Error('生成超时');
        if (failure) throw new Error(failure);
        emit({ type: 'done', text });
      } finally {
        clearTimeout(timer);
      }
    };

    run().catch((err) => {
      const message = err?.name === 'AbortError' ? (cancelled ? '已停止' : '生成超时') : humanizeError(err?.message || String(err));
      emit({ type: 'error', error: message });
    });

    return {
      on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      abort() { cancelled = true; controller.abort(); listeners.clear(); },
    };
  };
}
