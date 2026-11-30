/* ============================================================
   妙蛙写作 · 出网与代理
   不引第三方依赖：Electron 主进程里的 fetch 走 Chromium 网络栈，
   直接在 session 上 setProxy 就是全局代理；探活同理。
   pi-ai 的适配器接受自定义 fetch，所以代理在那一层注入即可。
   ============================================================ */
import { humanizeError } from './ai/provider.js';

/** 把设置里的 network 段算成实际要用的代理 URL */
export function resolveProxy(settings, sessionProxy) {
  const net = settings?.network || {};
  if (net.mode === 'none') return '';
  if (net.mode === 'manual') return normalizeProxyUrl(net.proxyUrl);
  // system：Electron 解析出的系统代理优先，其次环境变量
  const env =
    process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '';
  return normalizeProxyUrl(sessionProxy) || normalizeProxyUrl(env);
}

/** 统一成 Chromium proxyRules 认的写法：http://host:port / socks5://host:port */
export function normalizeProxyUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const withScheme = /^[a-z0-9+.-]+:\/\//i.test(s) ? s : 'http://' + s;
  try {
    const u = new URL(withScheme);
    const scheme = u.protocol.replace(':', '').toLowerCase();
    if (!['http', 'https', 'socks4', 'socks5'].includes(scheme)) return '';
    if (!u.hostname) return '';
    return `${scheme}://${u.hostname}${u.port ? ':' + u.port : ''}`;
  } catch {
    return '';
  }
}

/** 系统代理：问 Electron 要，而不是自己猜（带超时，绝不阻塞设置读取） */
export function systemProxyFor(window, url = 'https://api.deepseek.com', timeoutMs = 1500) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v || '');
    };
    const timer = setTimeout(() => finish(''), timeoutMs);
    try {
      const ses = window?.webContents?.session;
      if (!ses) {
        clearTimeout(timer);
        return finish('');
      }
      ses.resolveProxy(url, (proxy) => {
        clearTimeout(timer);
        const first = String(proxy || '').split(';')[0].trim();
        if (!first || /^DIRECT/i.test(first)) return finish('');
        const m = /^(PROXY|HTTPS|SOCKS5?|SOCKS4)\s+(\S+)/i.exec(first);
        if (!m) return finish('');
        const raw = m[1].toUpperCase();
        const scheme = raw.startsWith('SOCKS') ? raw.toLowerCase() : raw === 'HTTPS' ? 'https' : 'http';
        finish(`${scheme}://${m[2]}`);
      });
    } catch {
      clearTimeout(timer);
      finish('');
    }
  });
}

/**
 * 把代理装到 Electron 的 session 上。
 * 这样主进程里所有走 Chromium 栈的请求（包括 pi-ai 的 fetch）都会用上它。
 * 同样带超时——网络栈卡住不该连带设置面板一起卡死。
 */
export async function applySessionProxy(window, proxyUrl, timeoutMs = 2000) {
  const ses = window?.webContents?.session;
  if (!ses) return false;
  const apply = proxyUrl
    ? ses.setProxy({ proxyRules: proxyUrl, proxyBypassRules: '<local>' })
    : ses.setProxy({ mode: 'system' });
  try {
    const timed = new Promise((resolve) => setTimeout(() => resolve('timeout'), timeoutMs));
    const r = await Promise.race([apply.then(() => 'done').catch(() => 'fail'), timed]);
    return r === 'done';
  } catch {
    return false;
  }
}

/** 保留给未来的自定义 fetch 注入点（当前 Electron 的 fetch 已够用） */
export function makeFetch() {
  return undefined;
}

/** 设置面板里的「测试代理」：真发一次请求，不只看字符串 */
export async function testProxy(settings, sessionProxy, { timeoutMs = 12000 } = {}) {
  const url = resolveProxy(settings, sessionProxy);
  const probe = 'https://api.deepseek.com';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // 只要拿到任何 HTTP 响应就说明链路通（401 也算通，说明能连上）
    const res = await fetch(probe, {
      method: 'GET',
      signal: controller.signal,
      headers: { 'user-agent': 'MiaoWa-proxy-test' },
    });
    return { ok: true, proxy: url || '直连', status: res.status, target: probe };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? '连接超时' : err?.message || String(err);
    return { ok: false, proxy: url || '直连', error: humanizeError(msg), target: probe };
  } finally {
    clearTimeout(timer);
  }
}
