/* 拖拽排序基建守卫（2026-11-26）：顺序存储 + swap/shift 纯逻辑。TDD 先 RED。 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'ui', 'app.js'), 'utf8');
let PASS = 0, FAIL = 0;
function check(n, c, d) {
  if (c) { PASS++; console.log('  PASS ' + n); }
  else { FAIL++; console.log('  FAIL ' + n + (d ? ' | ' + d : '')); }
}
function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) return null;
  let depth = 0, i = src.indexOf('{', start), ended = false;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) { ended = true; break; } }
  }
  return ended ? src.slice(start, i + 1) : null;
}

const store = {};
function makeCtx() {
  return {
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
    },
  };
}

// 函数存在性（R1：makeSortable 加静态断言防漏）
['loadOrder', 'saveOrder', 'reorderSwap', 'reorderShift', 'makeSortable'].forEach(name => {
  check('F-' + name + ' 存在', !!extractFn(APP, name));
});

// T-Stale（Review Focus）：无效 id 过滤 + 新 id 按 validIds 顺序补齐
const loadSrc = extractFn(APP, 'loadOrder');
const saveSrc = extractFn(APP, 'saveOrder');
if (loadSrc && saveSrc) {
  const c = makeCtx();
  vm.createContext(c);
  vm.runInContext(loadSrc + '\n' + saveSrc, c);
  c.saveOrder('rl-order-test', ['genshin', 'ghost-game', 'zzz']);
  const order = c.loadOrder('rl-order-test', ['genshin', 'zzz', 'starrail']);
  check('T-Stale 过滤无效 id 并补齐',
    JSON.stringify(order) === JSON.stringify(['genshin', 'zzz', 'starrail']),
    JSON.stringify(order));
  // 空缓存 → 全量 validIds
  const c2 = makeCtx();
  vm.createContext(c2);
  vm.runInContext(loadSrc + '\n' + saveSrc, c2);
  const all = c2.loadOrder('rl-order-empty', ['genshin', 'zzz']);
  check('T-Empty 空缓存返回全量', JSON.stringify(all) === JSON.stringify(['genshin', 'zzz']), JSON.stringify(all));
}

// T-Order：swap / shift 纯逻辑
const swapSrc = extractFn(APP, 'reorderSwap');
const shiftSrc = extractFn(APP, 'reorderShift');
if (swapSrc && shiftSrc) {
  const c = makeCtx();
  vm.createContext(c);
  vm.runInContext(swapSrc + '\n' + shiftSrc, c);
  check('T-Order swap', JSON.stringify(c.reorderSwap(['a', 'b', 'c'], 0, 2)) === JSON.stringify(['c', 'b', 'a']));
  check('T-Order shift', JSON.stringify(c.reorderShift(['a', 'b', 'c'], 0, 2)) === JSON.stringify(['b', 'c', 'a']));
  check('T-Order 越界不变', JSON.stringify(c.reorderSwap(['a'], 0, 5)) === JSON.stringify(['a']));
}

console.log('\nPASS ' + PASS + ' / FAIL ' + FAIL);
process.exit(FAIL ? 1 : 0);
