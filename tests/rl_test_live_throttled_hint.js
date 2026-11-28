/* 实时查询被冷却拦截时的前端提示（2026-11-28）。
 * 背景：/api/live 被 300 秒统一冷却拦截时返回 throttled=true，此前前端
 * 不消费该字段，hint 只回「查询时间 XX（历史缓存 · 点「刷新」获取实时）」——
 * 用户点完刷新时间不变，体感就是「点了没反应」。
 * 方法：从 ui/app.js 抽取 renderLive 的真实源码（begin/end 标记之间），
 * 在 mock 上下文里执行，断言 throttled 时 hint 为「查询冷却中，请稍候再试」；
 * 非 throttled 时走既有 generated_at / cached / stale 三态逻辑（回归保护）——
 * 针对真实生产代码，非字符串钉。
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'ui', 'app.js'), 'utf8');

const B = '/* live-hint-throttled-begin */';
const E = '/* live-hint-throttled-end */';

let PASS = 0, FAIL = 0;
const FAILED = [];
function check(name, cond, detail) {
  if (cond) { PASS++; console.log('  PASS ' + name); }
  else { FAIL++; FAILED.push(name + (detail ? ' | ' + detail : '')); console.log('  FAIL ' + name + (detail ? ' | ' + detail : '')); }
}

const bs = APP.indexOf(B);
const es = APP.indexOf(E);
check('T1 app.js 存在 renderLive 抽取块（begin/end 标记）', bs >= 0 && es > bs,
      'begin=' + bs + ' end=' + es);

/* 执行抽取的 hint 逻辑块（begin/end 之间），注入 hint 与 d，
   返回最终写入 hint.textContent 的值 */
function runRenderLive(d) {
  if (bs < 0 || es <= bs) return null;
  const code = APP.slice(bs + B.length, es);
  const hints = [];
  const hintObj = {
    get textContent() { return hints[hints.length - 1] || ''; },
    set textContent(v) { hints.push(v); },
  };
  const ctx = { hint: hintObj, d: d, console: console };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return hints[hints.length - 1];
}

if (bs >= 0 && es > bs) {
  // throttled 时：只给冷却提示，不拼接查询时间
  check('T2 throttled 时 hint 为「查询冷却中，请稍候再试」',
        runRenderLive({ throttled: true }) === '查询冷却中，请稍候再试',
        JSON.stringify(runRenderLive({ throttled: true })));

  // 非 throttled + 实时：走既有 generated_at 逻辑（回归）
  var r3 = runRenderLive({ generated_at: '2026-11-28 22:25:40' });
  check('T3 实时查询 hint 含查询时间且无缓存标记',
        r3 === '查询时间 2026-11-28 22:25:40', JSON.stringify(r3));

  // 非 throttled + stale：历史缓存态（回归）
  var r4 = runRenderLive({ generated_at: '2026-11-28 22:02:45', cached: true, stale: true });
  check('T4 stale 时 hint 含「历史缓存 · 点「刷新」获取实时」',
        r4 === '查询时间 2026-11-28 22:02:45（历史缓存 · 点「刷新」获取实时）', JSON.stringify(r4));

  // 非 throttled + 缓存：45 秒内缓存态（回归）
  var r5 = runRenderLive({ generated_at: '2026-11-28 22:25:40', cached: true });
  check('T5 缓存时 hint 含「45 秒内缓存」',
        r5 === '查询时间 2026-11-28 22:25:40（45 秒内缓存）', JSON.stringify(r5));
}

console.log('');
console.log('='.repeat(50));
console.log('PASS ' + PASS + ' / FAIL ' + FAIL);
if (FAILED.length) { console.log('失败项：'); FAILED.forEach(function(f){ console.log('  - ' + f); }); }
process.exit(FAIL ? 1 : 0);
