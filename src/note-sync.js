import { normalizeDrawRecord, parseDrawsInput } from './parser.js';
import { isUsableDraw } from './audit.js';
import { rawGithubDbUrl } from './sync.js';
import { DEFAULT_CONFIG } from './constants.js';
import { dueDrawDate } from './china-time.js';

// Compare the seven numbers irrespective of the order of the six regular balls.
export function planSync(local, remote) {
  const existing = new Map(local.map(r => [r.label, r]));
  const seen = new Map();
  for (const d of remote) {
    if (!d) throw new Error('数据源包含无效开奖');
    if (!isUsableDraw(d)) {
      const latest = local.at(-1);
      if (d.year > latest.year || (d.year === latest.year && d.periodNum > latest.periodNum)) {
        throw new Error(`数据源第 ${d.id} 期的开奖号码不完整，已停止写入`);
      }
      continue; // 历史底库可能含无效样本，不参与同步
    }
    const nums = [...d.numbers, d.special];
    const signature = a => [...a.slice(0, 6)].sort((x,y) => x-y).join(',') + '|' + a[6];
    if (seen.has(d.id) && signature(seen.get(d.id)) !== signature(nums)) {
      throw new Error(`数据源里第 ${d.id} 期出现了两种不同的开奖号码`);
    }
    seen.set(d.id, nums);
    const old = existing.get(d.id);
    if (old && old.usable && signature(old.raw7) !== signature(nums)) {
      throw new Error(`第 ${d.id} 期与本地已保存的号码不一致，请先核对后再同步`);
    }
  }
  const latest = local.at(-1);
  let year = latest.year, period = latest.periodNum;
  const later = remote.filter(d => d.year > year || (d.year === year && d.periodNum > period)).sort((a,b) => a.year-b.year || a.periodNum-b.periodNum);
  const result = [];
  for (const d of later) {
    if (result.some(r => r.id === d.id)) continue;
    const days = (Date.UTC(year+1,0,1)-Date.UTC(year,0,1))/86400000;
    if (++period > days) { year++; period = 1; }
    const expected = `${year}-${String(period).padStart(3,'0')}`;
    if (d.id !== expected) {
      throw new Error(`期号不连续：缺少第 ${expected} 期，数据源却提供了第 ${d.id} 期（已跳过，不会跳期写入）`);
    }
    result.push(d);
  }
  return result;
}

async function request(url, json = false, timeout = 8000) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {cache:'no-store', signal:controller.signal});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!json) return parseDrawsInput(await response.text());
    const payload = await response.json();
    if (!Array.isArray(payload.draws) || !payload.draws.length) throw new Error('数据源没有开奖记录');
    return payload.draws.map(d => { const row = normalizeDrawRecord(d); if (!row) throw new Error('数据源包含无效开奖'); return row; });
  } finally { clearTimeout(timer); }
}
async function upstream(local) {
  let reachable = false;
  const url = DEFAULT_CONFIG.remoteSourceUrl;
  for (const source of [url, `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`, `https://corsproxy.io/?${encodeURIComponent(url)}`, `https://r.jina.ai/${url}`]) {
    let rows;
    try { rows = await request(source, false, 5000); } catch { continue; }
    if (!rows.length) continue;
    reachable = true;
    const additions = planSync(local, rows); // 冲突、缺期必须报错，不能当网络故障跳过
    if (additions.length) return additions;
    // 可解析不等于新鲜：代理可能还缓存着昨天的页面，继续尝试下一源。
  }
  return reachable ? [] : null;
}

/**
 * 同步状态三态：进行中 / 成功 / 失败（失败与「没有新数据」必须区分开，避免用户以为同步成功了）
 * @param {'pending'|'ok'|'warn'|'error'} state
 */
function setSyncState(state, text) {
  const status = document.getElementById('syncStatus');
  const button = document.getElementById('syncNow');
  if (status) {
    status.textContent = text;
    status.dataset.state = state;
  }
  if (button) {
    button.classList.toggle('is-busy', state === 'pending');
    button.setAttribute('aria-busy', state === 'pending' ? 'true' : 'false');
  }
  return text;
}

async function syncNow() {
  const button = document.getElementById('syncNow');
  if (button.disabled) return;
  const local = window.noteSync.records();
  const localLatest = local.length ? local[local.length - 1].label : '—';
  button.disabled = true;
  setSyncState('pending', `正在检查最新开奖…（本机最新：${localLatest}）`);
  try {
    const urls = [new URL(`./data/draws.json?_r=${Date.now()}`, location.href).href];
    const raw = rawGithubDbUrl(location.href); if (raw) urls.push(`${raw}?_r=${Date.now()}`);
    const responses = await Promise.allSettled(urls.map(url => request(url, true)));
    const sources = responses.filter(r => r.status === 'fulfilled').map(r => r.value);
    sources.sort ( (a,b) => Math.max(...b.map(d=>d.year*1000+d.periodNum)) - Math.max(...a.map(d=>d.year*1000+d.periodNum)) );
    let rows = sources.length ? planSync(local, sources[0]) : [];
    let from = '仓库';
    if (!rows.length) {
      setSyncState('pending', `仓库暂无新期次（最新 ${localLatest}），正在尝试上游开奖源…`);
      const remote = await upstream(local);
      if (remote !== null) { rows = remote; from = '上游开奖源'; }
      else if (!sources.length) throw new Error('网络或数据源暂时不可用，请稍后重试');
      else {
        setSyncState('warn', `⚠️ 仓库暂无新期次（本地最新 ${localLatest}）；上游暂不可用，请稍后重试`);
        return;
      }
    }
    if (!rows.length) {
      setSyncState('warn', `⚠️ 没有更新的期次（本机最新 ${localLatest}）；数据源暂未提供更新记录，不是失败。`);
      return;
    }
    // apply 现在返回 Promise（页面重渲染是异步的），等它完成再报同步成功
    await window.noteSync.apply(rows);
    setSyncState('ok', `✅ 已从${from}同步 ${rows.length} 期，最新 ${rows.at(-1).id}`);
  } catch (e) {
    const message = String(e?.message || '未知错误');
    setSyncState('error', `❌ 同步失败：${message}`);
    console.warn('[同步失败]', e);
  } finally {
    button.disabled = false;
    button.classList.remove('is-busy');
    button.setAttribute('aria-busy', 'false');
  }
}
// 页面打开时自动检查，保持前台时对尚未取得的目标期重试；恢复前台或联网后也检查。
// 页面关闭后由仓库的 Actions 更新底库，浏览器不能在关闭时运行。
export function startAutoSync({ run, doc, win, latestDate = () => '', intervalMs = 30 * 1000, initialDelayMs = 3000, now = Date.now }) {
  let lastAttempt = -Infinity;
  let lastTarget = '';
  let running = false;
  const check = async () => {
    if (running || doc.hidden || win.navigator.onLine === false) return;
    const stamp = now();
    const target = dueDrawDate(new Date(stamp));
    if (latestDate() >= target || (lastTarget === target && stamp - lastAttempt < intervalMs)) return;
    running = true;
    lastAttempt = stamp;
    lastTarget = target;
    try { await run(); } finally { running = false; }
  };
  const initial = win.setTimeout(check, initialDelayMs);
  const timer = win.setInterval(check, intervalMs);
  doc.addEventListener('visibilitychange', check);
  win.addEventListener('online', check);
  return () => {
    win.clearTimeout(initial);
    win.clearInterval(timer);
    doc.removeEventListener('visibilitychange', check);
    win.removeEventListener('online', check);
  };
}

if (typeof document !== 'undefined') {
  document.getElementById('syncNow').addEventListener('click', syncNow);
  startAutoSync({ run: syncNow, latestDate: () => window.noteSync.latestDate(), doc: document, win: window });
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(() => {});
}
