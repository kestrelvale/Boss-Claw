// 平台登录态检测（渲染进程侧）。
// 以主进程读取 webview 持久化会话（persist:bossclaw）中的各平台鉴权 cookie 为准。
// 候选 cookie 名权威源 = main.cjs `WEBVIEW_AUTH_COOKIE_HINTS`（与 camoufox_server.py
// `PLATFORM_AUTH_COOKIE_HINTS` 双源同步），本文件不再重复枚举。
// 未登录（cookie 缺失/异常）时返回 false / null，供启动自动辅助 / 搜索采集前拦截，
// 以及底部状态栏展示各平台整体登录情况。
import type { JobPlatform } from './bossclaw/platforms';
import { PLATFORM_IDS } from './bossclaw/platforms';

export type PlatformLogins = Record<JobPlatform, boolean | null>;

function emptyLogins(): PlatformLogins {
  return Object.fromEntries(PLATFORM_IDS.map((p) => [p, null])) as PlatformLogins;
}

/**
 * 探测全部平台登录态：返回 BOSS 主登录（loggedIn，供既有拦截逻辑使用）
 * 与逐平台登录表（platforms）。
 * 主进程异常时不抛错，platforms 全为 null（等价「检测中」，与 BOSS 旧口径一致）。
 */
export async function checkAllPlatformsLogin(): Promise<{ loggedIn: boolean; platforms: PlatformLogins }> {
  const platforms = emptyLogins();
  try {
    const fn = window.electron?.bossLogin;
    if (typeof fn !== 'function') return { loggedIn: false, platforms };
    const res = (await fn()) as
      | { loggedIn?: boolean; platforms?: Record<string, boolean> }
      | null
      | undefined;
    if (res?.platforms) {
      for (const id of PLATFORM_IDS) {
        if (typeof res.platforms[id] === 'boolean') platforms[id] = res.platforms[id];
      }
    }
    return { loggedIn: Boolean(res && res.loggedIn), platforms };
  } catch {
    return { loggedIn: false, platforms };
  }
}

/** BOSS 登录三态细节（缺陷 D2/D3）：由主进程判定，含风控码与探针时间，UI 据此分档提示。 */
export type BossLoginDetail = {
  loggedIn: boolean;
  state: 'logged_in' | 'login_expired' | 'risk_control' | 'logged_out' | 'unknown';
  riskCode: string | null;
  riskMessage: string | null;
  at: number | null;
};

/**
 * 取 BOSS 登录细节。
 * 判定权威在主进程（jc:boss-login：cookie 存在性 + 过期 + 历史 code=31 + 只读探针），
 * 渲染进程不再自己猜——「cookie 在 = 已登录」是本项目已修复过的假阳性（问题 A3）。
 */
export async function checkBossLoginDetail(): Promise<BossLoginDetail> {
  const unknown: BossLoginDetail = { loggedIn: false, state: 'unknown', riskCode: null, riskMessage: null, at: null };
  try {
    const fn = window.electron?.bossLogin;
    if (typeof fn !== 'function') return { ...unknown, state: 'logged_out' };
    const res = (await fn()) as {
      loggedIn?: boolean;
      state?: string;
      riskCode?: string | number | null;
      staleReason?: string | null;
      riskStaleReason?: string | null;
      proxyHint?: string | null;
      probe?: { state?: string; code?: string | number | null; message?: string | null; at?: number | null } | null;
    } | null | undefined;
    if (!res) return unknown;
    const state = (res.state || (res.loggedIn ? 'logged_in' : 'logged_out')) as BossLoginDetail['state'];
    const probe = res.probe || null;
    return {
      loggedIn: Boolean(res.loggedIn),
      state,
      riskCode: res.riskCode != null ? String(res.riskCode) : null,
      // 主进程在风控时会带上「检测到系统代理 …：若开着 VPN/代理请先关掉」的提示
      riskMessage:
        (probe && probe.message) || res.riskStaleReason || (res.staleReason ? String(res.staleReason) : null),
      at: (probe && typeof probe.at === 'number' ? probe.at : null),
    };
  } catch {
    return unknown;
  }
}

/** BOSS 直聘单独登录态（兼容既有调用方：工作台投递前拦截 / 现场复核） */
export async function checkBossLogin(): Promise<boolean> {
  return (await checkBossLoginDetail()).loggedIn;
}