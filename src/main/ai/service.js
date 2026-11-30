/* ============================================================
   妙蛙写作 · AI 会话
   参照 PI-Desktop 的 native-pi-session：一个会话 = 一个 Agent +
   一组工具 + 一条可取消的流。事件直接推给渲染层。
   ============================================================ */
import { Agent } from '@earendil-works/pi-agent-core';
import { createModelRegistry, resolveApiKey, humanizeError, presetFor } from './provider.js';
import { createNovelTools, bookOutline } from './tools.js';

const SYSTEM_PROMPT = `你是「妙蛙」，一位资深中文小说编辑兼写手，工作在用户本地的妙蛙写作软件里。

工作方式：
- 用户会给你当前作品的信息，以及可能拖进来的引用片段（章节 / 角色 / 设定）。
- 想了解全局就先调 novel_outline，看具体正文用 chapter_read / chapter_read_many。
- 改正文用 chapter_write（覆盖）或 chapter_append（追加）。写入的是正文 HTML，你只需要给 Markdown 纯文本，段落之间空一行。
- 角色与设定用 role_* / lore_* 工具维护。角色近况要一条一条追加（role_state_add），不要把已有近况整段重写；分类只能是 年龄 / 位置 / 装备 / 秘密 / 关系。
- 删除类操作（chapter_delete / role_delete / lore_delete）必须先跟用户确认，不要擅自删除。

写作要求：
- 用简体中文，除非用户明确要求外语。
- 保持人物口吻与既有文风一致，不擅自改变设定。
- 续写时接着上一段的语气和节奏走，不要写总结、不要写作者按。
- 用户让你「先不要写进正文」时，只在对话里给稿子，不要调写入工具。

回答要短、准、有判断。不要复述用户的话，不要空泛鼓励。`;

const MAX_SESSIONS = 12;

export class AiService {
  constructor({ bridge, onEvent }) {
    this.bridge = bridge;
    this.onEvent = onEvent;
    this.sessions = new Map();
    this.seq = 0;
    const { tools, setBookId } = createNovelTools({
      bridge,
      onMutate: (book) => this.emit({ type: 'book:changed', bookId: book.id }),
    });
    this.tools = tools;
    this.setToolBookId = setBookId;
    this.currentBookId = null;
    /** 代理注入点：由主进程按设置赋值 */
    this.proxyFetch = undefined;
  }

  setProxy(fetchImpl) {
    this.proxyFetch = fetchImpl;
  }

  setBook(bookId) {
    this.currentBookId = bookId || null;
    this.setToolBookId(() => this.currentBookId);
  }

  emit(payload) {
    try {
      this.onEvent?.(payload);
    } catch {
      /* 渲染层没了就静默 */
    }
  }

  /** 新建会话。settings 决定用哪个模型。 */
  createSession({ settings, title } = {}) {
    const apiKey = resolveApiKey(settings);
    if (!apiKey) throw new Error('还没有配置 API Key，请先在设置 → 模型里填写。');
    const { models, model } = createModelRegistry(settings, apiKey);
    const proxyFetch = this.proxyFetch;

    const id = `s-${Date.now().toString(36)}-${(this.seq++).toString(36)}`;
    const pendingTools = new Map();

    const agent = new Agent({
      initialState: {
        systemPrompt: SYSTEM_PROMPT,
        model,
        thinkingLevel: settings.model.thinkingLevel || 'off',
        tools: this.tools,
        messages: [],
      },
      streamFn: (modelArg, context, options) => {
        const opts = { ...options, apiKey };
        if (proxyFetch) opts.fetch = proxyFetch;
        return models.streamSimple(modelArg, context, opts);
      },
      toolExecution: 'parallel',
    });

    const session = { id, agent, model, apiKey, title: title || '', pendingTools };
    this.sessions.set(id, session);
    this.attach(session);

    // 只留最近若干个会话，避免常驻内存无限增长
    if (this.sessions.size > MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest !== id) this.dispose(oldest);
    }
    return { id, model: model.id, provider: model.provider, title: session.title };
  }

  /** 把 agent 生命周期事件翻成渲染层能直接渲染的形状 */
  attach(session) {
    session.unsubscribe = session.agent.subscribe((event) => {
      const base = { sessionId: session.id };
      switch (event.type) {
        case 'agent_start':
          this.emit({ ...base, type: 'run:start' });
          break;
        case 'message_start':
          if (event.message?.role === 'assistant') this.emit({ ...base, type: 'assistant:start' });
          break;
        case 'message_update': {
          const ev = event.assistantMessageEvent;
          if (!ev) break;
          if (ev.type === 'text_delta' && ev.delta) {
            this.emit({ ...base, type: 'assistant:delta', text: ev.delta });
          } else if (ev.type === 'thinking_delta' && ev.delta) {
            this.emit({ ...base, type: 'assistant:thinking', text: ev.delta });
          }
          break;
        }
        case 'message_end': {
          const msg = event.message;
          if (msg?.role === 'assistant') {
            if (msg.errorMessage) {
              this.emit({ ...base, type: 'assistant:error', error: humanizeError(msg.errorMessage) });
            } else {
              this.emit({
                ...base,
                type: 'assistant:end',
                usage: msg.usage || null,
                text: (msg.content || [])
                  .filter((c) => c.type === 'text')
                  .map((c) => c.text)
                  .join(''),
              });
            }
          }
          break;
        }
        case 'tool_execution_start':
          session.pendingTools.set(event.toolCallId, { name: event.toolName, args: event.args, at: Date.now() });
          this.emit({
            ...base,
            type: 'tool:start',
            toolCallId: event.toolCallId,
            name: event.toolName,
            label: this.toolLabel(event.toolName),
            args: event.args,
          });
          break;
        case 'tool_execution_end': {
          session.pendingTools.delete(event.toolCallId);
          this.emit({
            ...base,
            type: 'tool:end',
            toolCallId: event.toolCallId,
            name: event.toolName,
            label: this.toolLabel(event.toolName),
            isError: !!event.isError,
            durationMs: event.durationMs || 0,
            summary: summarizeToolResult(event),
          });
          break;
        }
        case 'turn_end':
          this.emit({ ...base, type: 'turn:end' });
          break;
        case 'agent_end':
          this.emit({ ...base, type: 'run:end', willRetry: !!event.willRetry });
          break;
        case 'agent_settled':
          this.emit({ ...base, type: 'run:settled', aborted: !!event.aborted });
          break;
        default:
          break;
      }
    });
  }

  toolLabel(name) {
    const t = this.tools.find((x) => x.name === name);
    return t?.label || name;
  }

  /**
   * 发一条用户消息。
   * 把「当前章 + 引用 chip + 相关设定卡」拼进用户消息的前缀，
   * 这样模型不用额外调用就能理解上下文。
   */
  async send({ sessionId, text, context }) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('会话不存在或已失效，请新建一个会话。');
    if (session.busy) throw new Error('上一条还在生成，先等它结束或点停止。');

    const prompt = composePrompt(text, context);
    session.busy = true;
    this.emit({ sessionId, type: 'user', text: text || '', context: context || null });

    try {
      await session.agent.prompt(prompt);
    } catch (err) {
      this.emit({ sessionId, type: 'assistant:error', error: humanizeError(err?.message || String(err)) });
    } finally {
      session.busy = false;
      this.emit({ sessionId, type: 'idle' });
    }
  }

  async abort(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    try {
      s.agent.abort();
      return true;
    } catch {
      return false;
    }
  }

  history(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return [];
    return (s.agent.state.messages || []).map((msg) => ({
      role: msg.role,
      text:
        typeof msg.content === 'string'
          ? msg.content
          : (msg.content || [])
              .filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join(''),
    }));
  }

  dispose(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    try {
      s.unsubscribe?.();
      s.agent.abort?.();
    } catch {
      /* ignore */
    }
    this.sessions.delete(sessionId);
    return true;
  }

  disposeAll() {
    for (const id of [...this.sessions.keys()]) this.dispose(id);
  }
}

/** 拼发给模型的完整输入：上下文块 + 用户原话 */
export function composePrompt(text, context) {
  const parts = [];
  if (context && typeof context === 'object') {
    const lines = [];
    if (context.book) {
      lines.push(`当前作品：${context.book.title || '未命名'}${context.book.genre ? ' · ' + context.book.genre : ''}`);
    }
    if (context.chapter) {
      lines.push(`当前章节：${context.chapter.title || '无题'}（id: ${context.chapter.id}）`);
      if (context.chapter.excerpt) lines.push(`当前正文（可能被截断）：\n"""\n${context.chapter.excerpt}\n"""`);
    }
    if (Array.isArray(context.refs) && context.refs.length) {
      lines.push('用户拖入的引用：');
      for (const r of context.refs.slice(0, 20)) lines.push(`- ${typeof r === 'string' ? r : r.text || JSON.stringify(r)}`);
    }
    if (Array.isArray(context.lore) && context.lore.length) {
      lines.push('相关设定：');
      for (const l of context.lore.slice(0, 12)) lines.push(`- ${l.name}（${l.cat || '未分类'}）：${l.desc || ''}`);
    }
    if (Array.isArray(context.roles) && context.roles.length) {
      lines.push('相关角色：');
      for (const r of context.roles.slice(0, 12)) lines.push(`- ${r.name}${r.sub ? ' / ' + r.sub : ''}：${r.intro || ''}`);
    }
    if (lines.length) parts.push('[上下文]\n' + lines.join('\n'));
  }
  const body = String(text || '').trim() || '（用户只拖入了引用，没有额外文字，请据此处理。）';
  parts.push('[用户]\n' + body);
  return parts.join('\n\n');
}

/** 工具结果压成一行摘要，给 UI 的 tools 行显示 */
function summarizeToolResult(event) {
  const res = event.result;
  if (!res) return event.isError ? '失败' : '';
  const text = (res.content || [])
    .filter((c) => c?.type === 'text')
    .map((c) => c.text)
    .join(' ');
  const oneLine = String(text || (event.isError ? '失败' : '完成')).replace(/\s+/g, ' ').trim();
  return oneLine.length > 160 ? oneLine.slice(0, 160) + '…' : oneLine;
}

export { bookOutline, presetFor };
