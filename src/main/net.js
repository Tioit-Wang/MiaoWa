import { humanizeError } from './ai/provider.js';

// Chromium resolves system/PAC rules per destination; never freeze a rule resolved for a different host.
export async function applyNetworkSettings(session, { mode, proxyUrl }) {
  if (mode !== 'manual') return session.setProxy({ mode: mode === 'none' ? 'direct' : 'system' });
  let u;
  try { u = new URL(proxyUrl.includes('://') ? proxyUrl : 'http://' + proxyUrl); } catch {}
  if (!u || !['http:', 'https:', 'socks4:', 'socks5:'].includes(u.protocol) || !u.hostname || u.username || u.password)
    throw new Error('请输入有效的 HTTP(S) 或 SOCKS 代理地址。');
  await session.setProxy({ mode: 'fixed_servers', proxyRules: u.protocol + '//' + u.host, proxyBypassRules: '<local>' });
}

export async function testProxy(settings, fetchImpl) {
  const target = settings.model.baseUrl || 'https://api.deepseek.com';
  const proxy = settings.network.mode === 'manual' ? settings.network.proxyUrl : settings.network.mode === 'system' ? '系统' : '直连';
  try {
    const res = await fetchImpl(target, { method: 'HEAD', signal: AbortSignal.timeout(12000), credentials: 'omit' });
    return { ok: true, proxy, status: res.status, target };
  } catch (e) {
    return { ok: false, proxy, error: humanizeError(e.message), target };
  }
}
