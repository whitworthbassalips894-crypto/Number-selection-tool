/**
 * 盲区互补引擎（#4 传导 / #5 蓄力 / #6 肖热）与双引擎并集的守卫测试。
 *
 * 把 index.html 的主脚本（到「历史回放」段之前）放进 vm 执行，直接调用页面里的
 * runTool2At / computeBlindPlan / unionTierNumbers —— 与页面跑的是同一份代码，
 * 没有任何测试替身。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { picker as sevenPicker } from './helpers/page.mjs';

const html = fs.readFileSync('index.html', 'utf8');
const scriptStart = html.indexOf('<script>\n') + '<script>\n'.length;
const scriptEnd = html.indexOf('/* ==================== 历史回放', scriptStart);
if (scriptStart < '<script>\n'.length || scriptEnd < 0) throw new Error('无法从 index.html 提取双引擎脚本');
const script = html.slice(scriptStart, scriptEnd) + `
globalThis.__dual = {
  BASE_RECORDS, WAVE_MAP, zoneOf,
  runTool2At, computeBlindPlan, selectPoolSeven, scoreStrategyPicks,
  rankCandidatesFromPlan, unionTierNumbers, tool2UnionTierNumbers, picksOfRow,
  UNION_TIER, T2U_TIER, UNION_BASE, TIER_SIZES, THERMO_DEFS, STRATEGY_GROUP_KEYS
};`;
const sandbox = { console, window: {} };
sandbox.window.__sevenPickerModule = sevenPicker;
sandbox.globalThis = sandbox;
const context = vm.createContext(sandbox);
vm.runInContext(script, context);
const api = context.__dual;

function sortedUnique(values) {
  return [...new Set(values)].sort((a, b) => a - b);
}

const usable = api.BASE_RECORDS.filter(r => r.usable);
assert.ok(usable.length > 1700, '底库应有足量有效数据');

async function plansAt(i) {
  const d = usable[i];
  const plan = await api.runTool2At(usable, i, d.year, d.periodNum, d.date);
  const blind = await api.computeBlindPlan(usable, i, d.year, d.periodNum, d.date, plan);
  return { d, plan, blind };
}

test('盲区三组：每组 7 码、组内去重升序，且与工具2 三组零重叠', async () => {
  // 覆盖最近 8 期 + 两段更早的历史，防止只在近期成立
  const idxs = [];
  for (let i = usable.length - 8; i < usable.length; i++) idxs.push(i);
  idxs.push(Math.floor(usable.length / 2), 60);
  for (const i of idxs) {
    const { d, plan, blind } = await plansAt(i);
    const covered = new Set(plan.union);
    for (const key of ['relay', 'mid', 'drain']) {
      const group = blind.groups[key];
      assert.equal(group.length, 7, `${d.label} 的 ${key} 应为 7 码`);
      assert.equal(new Set(group).size, 7, `${d.label} 的 ${key} 组内不应重复`);
      assert.deepEqual([...group], [...group].sort((a, b) => a - b), `${d.label} 的 ${key} 应升序`);
      for (const n of group) {
        assert.ok(n >= 1 && n <= 49, `${d.label} 号码越界：${n}`);
        assert.ok(!covered.has(n), `${d.label}：${n} 同时出现在工具2 三组与盲区 ${key}，零重叠被破坏`);
      }
    }
    // 盲区三组的并集就是盲区池内提名的全部号码
    assert.deepEqual([...blind.union], sortedUnique([...blind.groups.relay, ...blind.groups.mid, ...blind.groups.drain]));
    assert.ok(blind.union.length >= 12 && blind.union.length <= 21, `${d.label} 盲区并集规模异常：${blind.union.length}`);
  }
});

test('双引擎并集 = 综合前12 ∪ 工具2 三组 ∪ 盲区三组 去重，两边加起来且包含 12 码档', async () => {
  const idxs = [usable.length - 1, usable.length - 30, Math.floor(usable.length / 2)];
  for (const i of idxs) {
    const { d, plan, blind } = await plansAt(i);
    const ranked = api.rankCandidatesFromPlan(plan);
    const row = { ranked, union: [...plan.union], blindUnion: [...blind.union] };
    const merged = api.unionTierNumbers(row);

    const expect = sortedUnique([...ranked.slice(0, api.UNION_BASE), ...plan.union, ...blind.union]);
    assert.deepEqual([...merged], expect, `${d.label} 并集档口径不一致`);
    assert.equal(new Set(merged).size, merged.length, `${d.label} 并集不应有重复`);

    // 档位严格包含：12 码档 ⊆ 工具2全取 ⊆ 并集档
    const twelve = api.picksOfRow(row, 12);
    for (const n of twelve) assert.ok(merged.includes(n), `${d.label}：12 码档的 ${n} 不在并集里`);
    const t2u = api.picksOfRow(row, api.T2U_TIER);
    const t2uExpect = sortedUnique([...ranked.slice(0, api.UNION_BASE), ...plan.union]);
    assert.deepEqual([...t2u], t2uExpect, `${d.label} 工具2全取口径不一致（前12 ∪ 工具2三组）`);
    for (const n of twelve) assert.ok(t2u.includes(n), `${d.label}：12 码档的 ${n} 不在工具2全取里`);
    for (const n of t2u) assert.ok(merged.includes(n), `${d.label}：工具2全取的 ${n} 不在并集里`);

    // 「两边加起来」的主体互不重叠：工具2 三组 + 盲区三组 = 直接相加
    const both = sortedUnique([...plan.union, ...blind.union]);
    assert.equal(both.length, plan.union.length + blind.union.length, `${d.label} 两引擎三组应零重叠`);
    assert.ok(merged.length >= both.length, `${d.label} 并集至少覆盖两引擎三组`);

    // 近期规模应落在实测区间（29~38）附近，留出余量
    if (i >= usable.length - 60) {
      assert.ok(merged.length >= 24 && merged.length <= 44, `${d.label} 合并并集码数异常：${merged.length}`);
    }
  }
});

test('盲区计划复用 basePlan 与自行计算结果一致（不重复计算也不漂移）', async () => {
  const i = usable.length - 3;
  const d = usable[i];
  const plan = await api.runTool2At(usable, i, d.year, d.periodNum, d.date);
  const withBase = await api.computeBlindPlan(usable, i, d.year, d.periodNum, d.date, plan);
  const withoutBase = await api.computeBlindPlan(usable, i, d.year, d.periodNum, d.date);
  assert.equal(JSON.stringify(withBase.groups), JSON.stringify(withoutBase.groups), '传入 basePlan 不应改变结果');
  assert.deepEqual([...withBase.union], [...withoutBase.union]);
});

test('六组定义齐全：THERMO_DEFS / STRATEGY_GROUP_KEYS 各 6 条且键位正确', () => {
  assert.equal(api.THERMO_DEFS.length, 6);
  assert.deepEqual(Array.from(api.THERMO_DEFS, d => d.key),
    ['hitHot', 'hitCold', 'hitCycle', 'hitRelay', 'hitMid', 'hitDrain']);
  assert.deepEqual(Array.from(api.STRATEGY_GROUP_KEYS, g => g.key),
    ['hot', 'cold', 'cycle', 'relay', 'mid', 'drain']);
  assert.deepEqual([...api.TIER_SIZES], [5, 7, 10, 12, 16, 18]);
  assert.equal(api.T2U_TIER, 16);
});

test('selectPoolSeven 在给定池内选号：只从池里取、大小与波色大致均衡', () => {
  const pool = Array.from({ length: 30 }, (_, i) => i + 1); // 1..30（无 25 以下大号缺口…含 25~30）
  const scoreMap = new Float64Array(50);
  for (const n of pool) scoreMap[n] = 49 - n; // 分数随号码递减
  const chosen = [...api.selectPoolSeven(pool, scoreMap)];
  assert.equal(chosen.length, 7);
  assert.equal(new Set(chosen).size, 7);
  for (const n of chosen) assert.ok(pool.includes(n), `${n} 不应在池外`);
  assert.deepEqual(chosen, [...chosen].sort((a, b) => a - b));
  // 分数递减时应优先取小号，但大小均衡会把至少 3 个 25+ 的号换进来
  assert.ok(chosen.filter(n => n >= 25).length >= 3, '应通过大小均衡补足 3 个大号');
});
