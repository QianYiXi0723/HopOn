/* 概览卡（游戏+自定义混排）：停用项不占位（2026-11-29）。
 * 根因：renderOverview 只过 planned_today，漏 enabled（ui/app.js:3101）。
 * 方法：从 ui/app.js 抽取 renderOverview 真实源码，在 mock dlState/lastHistory/
 * card 渲染器下跑，断言渲染出的卡不含 enabled=false 的自定义项。
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'ui', 'app.js'), 'utf8');

let PASS = 0, FAIL = 0;
function check(name, cond, detail) {
  if (cond) { PASS++; console.log('  PASS ' + name); }
  else { FAIL++; console.log('  FAIL ' + name + (detail ? ' | ' + detail : '')); }
}

function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) return null;
  let depth = 0, i = src.indexOf('{', start), ended = false;
  for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') { depth--; if (!depth) { ended = true; break; } } }
  return ended ? src.slice(start, i + 1) : null;
}

const renderSrc = extractFn(APP, 'renderOverview');
const cardSrc = extractFn(APP, 'dailyCardHtml');
const orderSrc = extractFn(APP, 'getOverviewOrder');

check('renderOverview 存在', !!renderSrc);
check('dailyCardHtml 存在', !!cardSrc);
check('getOverviewOrder 存在', !!orderSrc);

function run(items, games) {
  const box = { innerHTML: '' };
  const esc = function(v){ return String(v).replace(/[&<>"']/g,function(s){
    return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]||s); }); };
  const ctx = {
    escHtml: esc,
    dlState: { items: items || [], default_template: '' },
    lastHistory: { games: games || [] },
    document: {
      getElementById: () => box,
    },
  };
  vm.createContext(ctx);
  // escHtml 在 dailyCardHtml 内被引用，先注入
  ctx.escHtml = esc;
  if (orderSrc) vm.runInContext(orderSrc, ctx);
  // gameCardHtml 依赖 todayCellFor/window.__liveMap，这里用占位串代替
  ctx.gameCardHtml = function(g){ return '<div class="card gcard game" data-id="' + ctx.escHtml(g.id) + '"></div>'; };
  ctx.bindGcardsSort = function(){};
  ctx.setSum = function(){};
  ctx.freqTxt = function(days){ return '每天'; };
  if (cardSrc) vm.runInContext(cardSrc, ctx);
  try { vm.runInContext(renderSrc, ctx); ctx.renderOverview(); }
  catch (e) { box.innerHTML = 'ERROR: ' + e.message + ' @ ' + (e.stack || '').split('\n')[1]; }
  return box.innerHTML;
}

const ENABLED = { id: 'cd-on', name: '已开', mode: 'merged', enabled: true, days: [true, true, true, true, true, true, true] };
const DISABLED = { id: 'cd-off', name: '已停', mode: 'merged', enabled: false, days: [true, true, true, true, true, true, true] };
const GAME = { id: 'genshin', name: '原神' };

function hasId(html, id) {
  // 卡容器与按钮都带 data-id，用卡容器（class=card gcard）判定
  const re = new RegExp('class="[^"]*gcard[^"]*"[^>]*data-id="' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"');
  return re.test(html);
}

check('T1 启用项渲染进概览', hasId(run([ENABLED]), 'cd-on'));
check('T2 停用项不渲染进概览', !hasId(run([DISABLED]), 'cd-off'));
check('T3 游戏卡始终渲染', hasId(run([], [GAME]), 'genshin'));
check('T4 启用项与游戏卡混排', hasId(run([ENABLED], [GAME]), 'genshin') && hasId(run([ENABLED], [GAME]), 'cd-on'));
check('T5 停用项与游戏卡混排时只有游戏卡', hasId(run([DISABLED], [GAME]), 'genshin') && !hasId(run([DISABLED], [GAME]), 'cd-off'));
check('T6 空数据不报错且无卡', run([]).indexOf('data-id') === -1);

console.log('HTML: ' + JSON.stringify(run([ENABLED], [GAME])).slice(0, 800));
console.log('');
console.log('='.repeat(50));
console.log('PASS ' + PASS + ' / FAIL ' + FAIL);
process.exit(FAIL ? 1 : 0);
