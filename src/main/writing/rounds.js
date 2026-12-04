/* ============================================================
   妙蛙写作 · 灵感会轮次的落盘与校验
   一个作品一个文件：<dataDir>/rounds/<bookId>.json
   ============================================================ */

const ID = /^[a-zA-Z0-9_-]{1,80}$/;

export function sanitizeBookId(id) {
  const value = String(id || '');
  if (!ID.test(value)) throw new Error('作品 ID 无效');
  return value;
}

const clip = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

/** 只保留渲染层需要的最小字段；任何异常数据整体丢弃 */
export function sanitizeRound(round) {
  if (!round || typeof round !== 'object') return null;
  const id = clip(round.id, 60);
  const question = clip(round.question, 2000).trim();
  if (!ID.test(id) || !question) return null;
  const answers = (Array.isArray(round.answers) ? round.answers : []).slice(0, 6).flatMap((a) => {
    const model = clip(a?.model, 200);
    if (!model) return [];
    return [{
      model,
      profileId: clip(a?.profileId, 120),
      label: clip(a?.label, 120) || model,
      text: clip(a?.text, 20000),
      complete: a?.complete === true,
      star: a?.star === true,
    }];
  });
  const chats = Object.create(null);
  for (const [who, turns] of Object.entries(round.chats && typeof round.chats === 'object' ? round.chats : {})) {
    if (!answers.some(a => (a.profileId ? JSON.stringify([a.profileId, a.model]) : a.model) === who) || !Array.isArray(turns)) continue;
    chats[who] = turns.slice(-20).flatMap((t) => {
      const question2 = clip(t?.question, 2000).trim();
      return question2 ? [{ question: question2, answer: clip(t?.answer, 20000) }] : [];
    });
  }
  return { id, time: clip(round.time, 40), question, answers, chats };
}
