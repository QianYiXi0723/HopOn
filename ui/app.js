
/* =========================== Tab 切换 =========================== */
const PANEL_NAMES = ['history', 'query', 'account', 'schedule'];
let schedTimer = null;

/* 当前页签（数据轮询的闸门：只轮询可见页）。
   F5 记忆（2026-11-14 用户裁决）：刷新回到离开时的页面，localStorage 持久化 */
let activeTab = (function() {
  const saved = localStorage.getItem('rl-tab');
  return ['history', 'query', 'account', 'schedule'].indexOf(saved) >= 0 ? saved : 'history';
})();

function switchTab(name){
  activeTab = name;
  localStorage.setItem('rl-tab', name);
  PANEL_NAMES.forEach(function(k){
    const panel = document.getElementById('tab-' + k);
    if (panel) {
      panel.classList.toggle('on', k === name);
    }
    const btn = document.querySelector('.nav button[data-tab="' + k + '"]');
    if (btn) btn.classList.toggle('on', k === name);
  });

  if (name === 'query') loadQuery();
  if (name === 'schedule') { loadSchedule(); startSchedPoll(); loadThresholds(); loadAutostart(); loadAlwaysNotify(); loadQuiet(); loadMobile(); } else { stopSchedPoll(); }
  /* 账号与通知已合并为一页：通知的三路加载并入 account 分支 */
  if (name === 'account') { loadDevice(); loadAccounts(); refreshNotice(); loadPush(); }
  if (name === 'history') { loadHistory(); loadLive(false); startHistoryPoll(); loadActivities(); }
  else { stopHistoryPoll(); }
}

function startSchedPoll(){
  stopSchedPoll();
  schedTimer = setInterval(loadSchedule, 3000);
}
function stopSchedPoll(){
  if (schedTimer) { clearInterval(schedTimer); schedTimer = null; }
}

document.querySelectorAll('.nav button[data-tab]').forEach(function(btn){
  btn.addEventListener('click', function(){ switchTab(this.dataset.tab); });
});


document.addEventListener('click', function(e){
  /* 点击高亮：点卡片/折叠框加 .active（蓝描边），点其它卡片时切换。
     常驻只是「点过」的痕迹，光标离开就由下面的 pointerout 撤掉（见下方注释）。
     各 .card 均适用（dev-card 入口卡也是 .card）。
     【死命令：同一事件只绑一次】原独立监听已并入本处理函数 */
  const card = e.target.closest('.card');
  document.querySelectorAll('.card.active').forEach(function(c){
    if (c !== card) c.classList.remove('active');
  });
  if (card) card.classList.add('active');

  const link = e.target.closest('[data-goto]');
  if (!link) return;
  e.preventDefault();
  switchTab(link.dataset.goto);
});

/* 点击高亮跟随光标：光标离开卡片范围立即恢复原样（原来会常驻到点下一张卡，
   看着像「选中」了却没有任何后续动作）。mouseleave 不冒泡，因此用 pointerout
   配 relatedTarget 判断是否真的离开——在卡片内部子元素之间移动不撤高亮。 */
document.addEventListener('pointerout', function(e){
  const card = e.target.closest('.card');
  if (!card || !card.classList.contains('active')) return;
  const to = e.relatedTarget;
  if (to && card.contains(to)) return;      // 还在同一张卡里，只是换了子元素
  card.classList.remove('active');
});

/* =========================== 通用提示 =========================== */
function toast(text, isErr){
  const el = document.getElementById('toast');
  el.textContent = text;
  el.className = 'show' + (isErr ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(function(){ el.className = ''; }, 2800);
}

/* 连接健康监测（2026-11-22，业界 reconnecting banner 模式）：
   连接类报错不再用瞬时 toast（手动安装/退出/启动的引擎空窗期会周期性
   轰炸——朋友机 .5→.6 手动装 Setup 实测），改为页面顶部**常驻横幅**：
   失联即显示「重连中…」，恢复自动消失。引擎空窗（安装 1-3 分钟/退出
   收尸/启动窗口）横幅持续表达状态不刷屏；真故障（引擎死 20 秒+）文案
   升级为红色。
   2026-11-23 重做（状态单源）：黑幕期静默闸改用 `_updStage`（后端
   GET /api/update/download 的 stage 驱动，安装发起后本地置 installing），
   不再读 localStorage rl-updating——业界无跨进程 UI 标记。 */
const _BOOT_AT = Date.now();
const _BOOT_GRACE_MS = 15000;
const _CONN_FAIL_MS = 20000;       // 连续失联超此时长才判真故障（文案升级）
let _connFailSince = 0;            // 首次失联时刻；0=当前连接正常
let _updStage = 'idle';            // 后端更新阶段（单源静默闸）；安装中='installing'

/* 更新进行中（含安装空窗）：这些阶段引擎会失联，横幅不该表达为故障 */
function _updInFlight(){
  return _updStage === 'downloading' || _updStage === 'verify'
      || _updStage === 'staging' || _updStage === 'staged'
      || _updStage === 'done' || _updStage === 'installing';
}

function _connBanner(text, isErr) {
  let box = document.getElementById('conn-banner');
  if (!box) {
    box = document.createElement('div');
    box.id = 'conn-banner';
    box.className = 'conn-banner';
    document.body.appendChild(box);
  }
  if (!text) { box.remove(); return; }
  box.textContent = text;
  box.className = 'conn-banner' + (isErr ? ' err' : '');
}

function toastConn(text){
  if (_updInFlight()) return;      // 更新期静默：黑幕/进度条已表达状态
  const now = Date.now();
  if (!_connFailSince) { _connFailSince = now; return; }   // 首次失联：静默记时
  if (now - _BOOT_AT >= _BOOT_GRACE_MS
      && now - _connFailSince >= _CONN_FAIL_MS) {
    _connBanner('无法连接本地服务——正在重连，请确认 HopOn 是否在运行', true);
  }
  /* 未超 20 秒（安装/退出/启动空窗）：静默记时，横幅由探活循环驱动 */
}

/* 连接探活：每 5 秒 GET /api/env，按响应内容判定（引擎死时壳拦截层返回
   502「引擎不可达」——fetch resolve 而非 reject，只靠 catch 会漏判）。
   失败驱动横幅、成功清除。与业务轮询独立——统一连接健康源。 */
function _connFailMark(){
  const now = Date.now();
  if (!_connFailSince) { _connFailSince = now; return; }
  if (now - _BOOT_AT < _BOOT_GRACE_MS) return;           // 启动宽限：不表达
  if (now - _connFailSince >= _CONN_FAIL_MS) {
    _connBanner('无法连接本地服务——正在重连，请确认 HopOn 是否在运行', true);
  } else {
    _connBanner('连接本地服务中…');
  }
}
setInterval(function(){
  if (_updInFlight()) { _connBanner(''); return; }       // 更新期：清横幅不表达
  fetch('/api/env', { cache: 'no-store' }).then(function(r){
    return r.json();
  }).then(function(d){
    if (d && d.version) {
      if (_connFailSince) { _connFailSince = 0; _connBanner(''); }   // 恢复：清横幅
    } else {
      _connFailMark();   // 502/空响应 = 引擎不可达
    }
  }).catch(function(){ _connFailMark(); });
}, 5000);

/* 页内通知轮询：daemon 的 toast 渠道把推送同步投到 data/toasts.json，
   这里 30s 取走未读（消费型队列，服务端取走即标已读）并逐条弹出。
   与页内操作提示共用同一个气泡位，队列 3s 一条防止互相顶掉。 */
const _pushToastQueue = [];
let _pushToastBusy = false;
function _drainPushToasts(){
  if (_pushToastBusy || !_pushToastQueue.length) return;
  _pushToastBusy = true;
  const item = _pushToastQueue.shift();
  toast(item.title + '\n' + item.body);
  setTimeout(function(){ _pushToastBusy = false; _drainPushToasts(); }, 3000);
}
function loadToasts(){
  fetch('/api/toasts').then(function(r){ return r.json(); }).then(function(d){
    if (!d.ok || !(d.items || []).length) return;
    _pushToastQueue.push(...(d.items || []));
    _drainPushToasts();
  }).catch(function(){ /* 静默：页内通知不是关键路径 */ });
}
loadToasts();
setInterval(loadToasts, 30000);

async function postJSON(url, payload){
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {})
  });
  return r.json();
}

/* =========================== 秒开缓存（localStorage） ===========================
   机制：每次成功拉到数据就落一份到 localStorage；页面一打开先用缓存把 KPI /
   报表 / 实时面板画出来（绝不让用户看 0/0 白屏），真实请求随后在后台静默刷新。
   key 带版本号，结构变更时旧缓存整体失效。 */
const CACHE_V = 'rl-cache-v1';

function cacheGet(key){
  try {
    const raw = localStorage.getItem(CACHE_V + ':' + key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

function cacheSet(key, val){
  try { localStorage.setItem(CACHE_V + ':' + key, JSON.stringify(val)); } catch (e) {}
}

/* KPI 静默刷新态计数：history 与 live 两路并发，最后一个到手才摘掉转圈 */
let kpiBusyCount = 0;
function kpiBusy(on){
  kpiBusyCount = Math.max(0, kpiBusyCount + (on ? 1 : -1));
  ['k-today', 'k-resin'].forEach(function(id){
    const el = document.getElementById(id);
    if (el) el.classList.toggle('refreshing', kpiBusyCount > 0);
  });
}

/* 秒开：用上次缓存先把界面画出来。缓存结构异常就当没有，走正常加载。 */
function renderCachedData(){
  const ch = cacheGet('history');
  if (ch && ch.has_data) {
    try {
      renderHistory(ch);
      renderKpiToday(ch);
    } catch (e) { console.warn('缓存报表渲染失败，走正常加载', e); }
  }
  const cl = cacheGet('live');
  if (cl && cl.ok !== false && (cl.games || []).length) {
    try { renderLive(cl); } catch (e) { console.warn('缓存实时面板渲染失败', e); }
  }
}

function escHtml(v){
  return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}

/* =========================== 账号绑定 =========================== */
let sid = null, timer = null;

/* 选择卡视觉与 input 状态严格同步：.on = 开启 */
function syncSelCard(box){
  const card = box.closest('.sel-card');
  if (card) card.classList.toggle('on', box.checked);
}

/* 标题行右侧的「全选」次级按钮：未全开 → 全开；已全开 → 取消全选。
   一次性合并成一个请求（2026-11-11）：原先按 m/s/k 三组串发三条，
   气泡互相顶掉只能看到最后一组；只提交真正翻面的游戏。 */
function toggleAllCards(){
  const boxes = [...document.querySelectorAll('.sel-card input')];
  const target = !boxes.every(function(b){ return b.checked; });
  const flipped = boxes.filter(function(b){ return b.checked !== target; });
  flipped.forEach(function(b){
    b.checked = target;
    syncSelCard(b);
  });
  updateLoginButtons();
  if (flipped.length) pushEnabled(null, flipped.map(function(b){ return b.value; }), target);
}

function pushEnabled(group, games, enabled){
  postJSON('/api/accounts/enabled', { games: games, enabled: enabled })
    .then(function(d){
      if (!d || !d.ok) { toast((d && d.message) || '设置失败', true); loadAccounts(); return; }
      toast(d.message || (enabled ? '已开启提醒' : '已关闭提醒'));
      kickLiveRefresh();   // 监控集变了：后台踢一次全量实时查询，缓存/托盘/概览跟进
    })
    .catch(function(){ toastConn('无法连接本地服务'); });
}

/* 监控开关变化后的缓存跟进（fire-and-forget 不阻塞 UI）：force 全量查询
   走引擎侧并发闸（连点去重）；新缓存落地后托盘 30s 内自动跟随。
   2026-11-16 去抖：连续切 N 个开关只在静止 500ms 后发一次，且 5 秒内
   最多一次——配合服务端 90 秒最短间隔护栏，绝不连环打私有接口 */
let _kickTimer = null, _kickLast = 0;
function kickLiveRefresh(){
  if (_kickTimer) clearTimeout(_kickTimer);
  _kickTimer = setTimeout(function(){
    _kickTimer = null;
    const now = Date.now();
    if (now - _kickLast < 5000) return;   // 5 秒内最多一次
    _kickLast = now;
    fetch('/api/live?refresh=1').catch(function(){});
  }, 500);
}

/* 「全选」按钮文案随状态变化 + 游戏监控抽屉的折叠摘要
   （2026-11-06：游戏监控收成抽屉后，收起时必须能看到「几款在监控」，
   否则要展开才知道自己在盯哪些游戏） */
function updateLoginButtons(){
  const boxes = [...document.querySelectorAll('.sel-card input')];
  const allOn = boxes.length > 0 && boxes.every(function(b){ return b.checked; });
  const btn = document.getElementById('btn-selall');
  if (btn) btn.textContent = allOn ? '取消全选' : '全选';
  const onCount = boxes.filter(function(b){ return b.checked; }).length;
  setSum('monitor', onCount + '/' + boxes.length + ' 参与',
         boxes.length ? ('已开启 ' + onCount + ' / 共 ' + boxes.length + ' 款游戏参与每日巡检') : '');
}

/* 从后端拉取真实的巡检开关与凭证状态，覆盖页面默认值 */
function loadAccounts(){
  fetch('/api/accounts').then(function(r){ return r.json(); }).then(function(d){
    if (!d || !d.ok) { credLoadFailed(); return; }
    /* 存一份映射，扫码选择弹窗按它显示游戏名与凭证状态 */
    window.__accounts = {};
    (d.items || []).forEach(function(it){ window.__accounts[it.id] = it; });
    (d.items || []).forEach(function(it){
      const box = document.querySelector(
        'input[name="m"][value="' + it.id + '"],input[name="s"][value="' + it.id + '"],input[name="k"][value="' + it.id + '"]');
      if (!box) return;
      box.checked = !!it.enabled;
      syncSelCard(box);
    });
    /* 存量配置里还没有账号行的游戏（如后加的鸣潮）：勾选框不跟 HTML 默认的
       checked 走——没有账号行就不算"参与巡检"，诚实显示未勾；绑定后
       write_kuro 建行，下次 loadAccounts 自动勾上 */
    [...document.querySelectorAll('.sel-card input')].forEach(function(box){
      if (!window.__accounts[box.value]) { box.checked = false; syncSelCard(box); }
    });
    renderCredHealth(d);
    renderCapsuleDots(d);
    updateLoginButtons();
  }).catch(credLoadFailed);
}

/* 读取失败要有真反馈：凭证健康抽屉停在「读取中…」是假加载 */
function credLoadFailed(){
  renderCredHealth({ ok: false, items: [] });
}

/* 胶囊黄点：该平台任一游戏未绑定凭证 → 点亮 */
function renderCapsuleDots(d){
  ['m', 's', 'k'].forEach(function(g){
    const dot = document.getElementById('cap-dot-' + g);
    if (!dot) return;
    const missing = (d.items || []).some(function(it){
      const box = document.querySelector('input[name="' + g + '"][value="' + it.id + '"]');
      return box && !it.has_credential;
    });
    dot.classList.toggle('on', missing);
  });
}

/* 凭证健康：紧凑列表。绿点 = 已绑定（含从未更新）· 黄点 = 超过 7 天未更新 · 红点 = 未绑定
   色彩纪律：健康一律绿点灰字，只有「过期/未绑定」才给警示色 */
function relTime(text){
  // "2026-10-27 22:00:33" -> "3天前"
  const m = String(text || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return String(text || '');
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const diff = Date.now() - t.getTime();
  if (diff < 0) return m[2] + '-' + m[3];
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return min + '分钟前';
  const h = Math.floor(min / 60);
  if (h < 24) return h + '小时前';
  const d = Math.floor(h / 24);
  if (d < 30) return d + '天前';
  return m[2] + '-' + m[3];
}

function credAgeDays(text){
  const m = String(text || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
  return (Date.now() - t) / 86400000;
}

function renderCredHealth(d){
  const box = document.getElementById('cred-health');
  const badge = document.getElementById('cred-health-badge');
  if (!box) return;
  if (d && d.ok === false) {
    box.innerHTML = '<div class="emptybox">读取账号状态失败，请点「刷新」或稍后重试。</div>';
    if (badge) badge.textContent = '-';
    return;
  }
  /* 列与徽章同口径 = 仅启用账号：与「今日完成 0/3」同一分母（KPI tip 的文档契约），
     未勾选游戏的凭证数据保留在配置里，重新勾选即原样恢复 */
  const items = ((d && d.items) || []).filter(function(i){ return i.enabled; });
  if (!items.length) {
    box.innerHTML = '<div class="emptybox">没有启用任何游戏账号。</div>';
    if (badge) badge.textContent = '-';
    return;
  }
  const bound = items.filter(function(i){ return i.has_credential; }).length;
  if (badge) {
    badge.textContent = bound + '/' + items.length + ' 已绑定';
    badge.className = 'badge' + (bound === items.length ? '' : ' warn');
  }
  box.innerHTML = '<div class="cred-list">' +
    items.map(function(it){
      const age = it.has_credential ? credAgeDays(it.credential_updated_at) : null;
      let st, stText, timeTxt;
      if (!it.has_credential) {
        st = 'err'; stText = '未绑定'; timeTxt = '从未更新';
      } else if (age == null) {
        st = 'ok'; stText = '已绑定'; timeTxt = '从未更新';
      } else if (age > 7) {
        st = 'warn'; stText = '超过 7 天未更新'; timeTxt = relTime(it.credential_updated_at);
      } else {
        st = 'ok'; stText = '已绑定'; timeTxt = relTime(it.credential_updated_at);
      }
      return '<div class="cred-row' + (st === 'err' ? ' bad' : '') +
             (st === 'warn' ? ' stale' : '') + '" data-gid="' + escHtml(it.id) +
             '" title="点击扫码更新该游戏凭证">' +
        selIconHtml(it.id, it.name || it.id) +
        '<div class="cred-info"><b>' + escHtml(it.name || it.id) + '</b>' +
        '<small>' + stText +
          (it.nickname ? ' · ' + escHtml(it.nickname) : '') + '</small></div>' +
        '<span class="cred-dot ' + st + '"></span>' +
        '<span class="cred-time">' + escHtml(timeTxt) + '</span>' +
        '</div>';
    }).join('') + '</div>';
}

/* 凭证行点击直达扫码（Discord 连接页范式：状态与动作同卡）：
   只预选该游戏，不改监控开关、不沿用「已绑定即预勾」默认 */
document.getElementById('cred-health').addEventListener('click', function(e){
  const row = e.target.closest('[data-gid]');
  if (!row) return;
  const box = document.querySelector('.sel-grid input[value="' + row.dataset.gid + '"]');
  if (box) openPickModal(box.name, [row.dataset.gid]);
});

/* 选择卡/凭证行的游戏图标：五款游戏都有官方图（终末地自 v1.1.8 起用 App Store 图） */
function selIconHtml(gid, name){
  const base = GAME_ICON[gid];
  if (!base) {
    return '<span class="sel-ico ph">' + escHtml(String(name || gid || '?').slice(0, 1)) + '</span>';
  }
  const v = ICON_STAMP.indexOf('__') === 0 ? '' : '?v=' + ICON_STAMP;
  return '<img class="sel-ico" alt="" src="' + base + '.png' + v +
         '" srcset="' + base + '@2x.png' + v + ' 2x">';
}

/* 把静态占位图替换成官方图标（GAME_ICON 定义后调用一次） */
function fillSelIcons(){
  document.querySelectorAll('.sel-card').forEach(function(card){
    const ph = card.querySelector('.sel-ico.ph');
    if (!ph) return;
    const input = card.querySelector('input');
    if (!input) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = selIconHtml(input.value, ph.textContent);
    const node = tmp.firstChild;
    if (node) ph.replaceWith(node);
  });
}

document.querySelectorAll('.sel-card input').forEach(function(box){
  syncSelCard(box);
  box.addEventListener('change', function(){
    syncSelCard(box);
    updateLoginButtons();
    pushEnabled(box.name, [box.value], box.checked);
  });
});

function badgeFor(state){
  return {
    creating:['准备中',''], waiting:['等待扫码','warn'], scanned:['已扫码','warn'],
    writing:['写入中',''], done:['完成','ok'], error:['失败','err']
  }[state] || [state,''];
}

function setBusy(busy){
  ['cap-m', 'cap-s'].forEach(function(id){
    const b = document.getElementById(id);
    if (b) b.disabled = busy;
  });
}

function render(d){
  const stage = document.getElementById('stage');
  stage.hidden = false;
  const pair = badgeFor(d.state);
  const badge = document.getElementById('badge');
  badge.textContent = pair[0];
  badge.className = 'badge ' + pair[1];
  document.getElementById('msg').textContent = d.message || '';

  const box = document.getElementById('qrbox');
  if (d.qr) {
    if (!box.querySelector('img')) box.innerHTML = '<img alt="登录二维码">';
    box.querySelector('img').src = 'data:image/png;base64,' + d.qr;
  } else if (d.state === 'creating' || d.state === 'writing') {
    box.innerHTML = '<span class="ph"><span class="spinner"></span>请稍候…</span>';
  }

  const kv = document.getElementById('detail');
  const items = [];
  if (d.detail) {
    if (d.detail.ltuid) items.push('米游社 ID：<code>' + d.detail.ltuid + '</code>');
    if (d.detail.games && d.detail.games.length) items.push('已更新：' + d.detail.games.join('、'));
    if (d.detail.note) items.push(d.detail.note);
  }
  if (d.results && d.results.length && (d.results.length > 1 || d.state === 'error')) {
    const rows = d.results.map(function(r){
      /* skipped = 正常跳过（账号下没这款游戏）：灰色 –，别画成红 ✗ 吓人 */
      if (r.skipped) {
        return '<div><span class="dim">–</span>' + r.label +
               (r.note ? ' — ' + r.note : '') + '</div>';
      }
      return '<div><span class="' + (r.ok ? 'i-ok' : 'i-no') + '">' +
             (r.ok ? '✓' : '✗') + '</span>' + r.label +
             (r.note ? ' — ' + r.note : '') + '</div>';
    }).join('');
    items.push('<div class="res">' + rows + '</div>');
  }
  kv.innerHTML = items.join('<br>');
  kv.hidden = items.length === 0;
}

/* 当场验货（2026-11-19 #78）：绑定完成后对新绑定的游戏各发一次只读查询，
   结果只展示不计账。mode='dialog'：结果行追加进扫码弹窗（米/森，弹窗停留）；
   mode='toast'：逐游戏 toast（库街区，弹窗即关）。冷却中的游戏给「重验」钮。 */
function probeBinding(games, mode){
  if (!games || !games.length) return;
  postJSON('/api/probe_binding', { games: games }).then(function(d){
    if (!d || !d.ok) {
      toast('当场验货失败：' + ((d && d.error) || '未知原因'), true);
      return;
    }
    const rows = (d.games || []).map(function(g){
      if (g.cooled) return { cls: 'dim', mark: '–',
        text: g.game_name + ' 风控冷却中，稍后自动再验', retry: true };
      if (g.ok && g.no_account) return { cls: 'i-ok', mark: '✓',
        text: g.game_name + ' 凭证有效（账号下暂无角色，建号后自动生效）' };
      if (g.ok && g.stale) return { cls: 'i-ok', mark: '✓',
        text: g.game_name + ' 凭证有效（数据待更新：' + g.stale + '）' };
      if (g.ok) return { cls: 'i-ok', mark: '✓', text: g.game_name + ' 查询成功' };
      return { cls: 'i-no', mark: '✗',
        text: g.game_name + ' ' + (g.error || '查询失败') };
    });
    if (!rows.length) return;
    if (mode === 'dialog') probeRenderDialog(rows);
    else rows.forEach(function(r){
      toast(r.mark + ' ' + r.text, r.cls === 'i-no');
    });
  }).catch(function(){ toastConn('当场验货无法连接本地服务'); });
}

function probeRenderDialog(rows){
  const detail = document.getElementById('detail');
  if (!detail) return;
  let box = document.getElementById('probe');
  if (!box) {
    box = document.createElement('div');
    box.id = 'probe';
    detail.parentNode.insertBefore(box, detail.nextSibling);
  }
  box.innerHTML = '<div class="dim">当场验货</div>' + rows.map(function(r){
    return '<div><span class="' + r.cls + '">' + r.mark + '</span>' + r.text +
           (r.retry
             ? ' <button type="button" class="btn sm" id="btn-reprobe">重验</button>'
             : '');
  }).join('<br>');
  const rb = document.getElementById('btn-reprobe');
  if (rb) rb.addEventListener('click', function(){
    probeBinding(lastTargets, 'dialog');
  });
}

async function start(provider, targets){
  reset();
  lastTargets = (targets || []).slice();
  setBusy(true);
  document.getElementById('modal-title').textContent =
    provider === 'mihoyo' ? '米游社扫码登录' : '森空岛扫码登录';
  const url = '/api/start?provider=' + encodeURIComponent(provider)
            + '&targets=' + encodeURIComponent(targets.join(','));
  try {
    const r = await fetch(url);
    const d = await r.json();
    if (!d.ok) { showError(d.message); setBusy(false); return; }
    sid = d.sid;
    poll(pollEpoch);
  } catch (e) {
    showError('无法连接本地服务：' + e);
    setBusy(false);
  }
}

/* ---------- 两步式扫码：第一步先选游戏，第二步才生成二维码 ---------- */
const PROVIDER_OF = { m: 'mihoyo', s: 'skland' };
/* 未绑定（后端还没有账号行）时的显示名兜底——选卡弹窗不能露出裸 id */
const GAME_LABELS = {
  genshin: '原神', starrail: '崩坏：星穹铁道', zzz: '绝区零', bh3: '崩坏3',
  arknights: '明日方舟', endfield: '明日方舟：终末地', wuwa: '鸣潮', pgr: '战双帕弥什',
};
let kuroBindTargets = ['wuwa', 'pgr'];   // 库街区绑定目标（选卡弹窗决定，默认两款）
const PROVIDER_LABEL = { m: '米游社', s: '森空岛' };
let pickGroup = null;

/* 点胶囊 → 打开选择弹窗（默认勾选已绑定凭证的游戏，未绑定不勾） */
function openPickModal(group, forced){
  pickGroup = group;
  const pickBtn = document.getElementById('btn-pick-next');
  if (pickBtn) pickBtn.textContent = group === 'k' ? '下一步：绑定账号' : '下一步：生成二维码';
  const accs = window.__accounts || {};
  const boxes = [...document.querySelectorAll('input[name="' + group + '"]')];
  document.getElementById('pick-list').innerHTML = boxes.map(function(b){
    const it = accs[b.value] || {};
    const name = it.name || GAME_LABELS[b.value] || b.value;
    const bound = it.has_credential === true;
    const known = it.has_credential === true || it.has_credential === false;
    const stateText = bound ? '已绑定凭证' : (known ? '未绑定' : '凭证状态未知');
    /* forced（凭证行点击直达）：只勾指定游戏——动作针对单个条目，
       不沿用「已绑定即预勾」默认，也绝不触碰监控开关 */
    const checked = forced ? (forced.indexOf(b.value) !== -1) : bound;
    return '<label class="pick-row">' +
      '<input type="checkbox" value="' + escHtml(b.value) + '"' + (checked ? ' checked' : '') + '>' +
      selIconHtml(b.value, name) +
      '<span class="pick-name">' + escHtml(name) +
        '<small>' + stateText + '</small></span>' +
      '</label>';
  }).join('');
  document.getElementById('pick-title').textContent =
    '选择要登录的游戏 · ' + (PROVIDER_LABEL[group] || '');
  updatePickNext();
  document.getElementById('pick-modal').hidden = false;
}

/* 取消/关闭：只收起弹窗，此时还没创建任何扫码会话，无副作用 */
function closePick(){
  document.getElementById('pick-modal').hidden = true;
  pickGroup = null;
}

/* 设备伪装：点击入口卡弹配置弹窗（低频专注任务用模态，不再抽屉展开） */
function openDev(){
  document.getElementById('dev-modal').hidden = false;
}
function closeDev(){
  document.getElementById('dev-modal').hidden = true;
}
/* Esc 统一退出所有模态（Nielsen #3/#4：同类组件同一套紧急出口）；
   stage 关闭走 reset()——进行中的扫码会话关闭即中断，语义等同其 ✕ 按钮 */
document.addEventListener('keydown', function(e){
  if (e.key !== 'Escape') return;
  if (!document.getElementById('dev-modal').hidden) { closeDev(); return; }
  if (!document.getElementById('pick-modal').hidden) { closePick(); return; }
  if (!document.getElementById('update-modal').hidden) { closeUpdateModal(); return; }
  if (!document.getElementById('stage').hidden) reset();
});
/* 遮罩点击关闭：pick/dev/addtime（关闭均无副作用）；stage 例外——
   进行中的扫码会话防误触中断（错误预防优先于一致，故意不一致） */
document.querySelectorAll('.modal-mask').forEach(function(mask){
  if (mask.id === 'stage') return;
  mask.addEventListener('click', function(e){
    if (e.target !== mask) return;
    if (mask.id === 'pick-modal') closePick();
    else if (mask.id === 'dev-modal') closeDev();
    else if (mask.id === 'update-modal') closeUpdateModal();
    else if (mask.id === 'addtime-modal') rlCloseAddTime();
  });
});

function pickedGames(){
  return [...document.querySelectorAll('#pick-list input:checked')].map(function(i){
    return i.value;
  });
}

function updatePickNext(){
  const btn = document.getElementById('btn-pick-next');
  if (btn) btn.disabled = pickedGames().length === 0;
}

/* 第二步：拿勾选结果去申请二维码（进入原有的扫码浮层流程） */
function confirmPick(){
  const targets = pickedGames();
  if (!targets.length || !pickGroup) return;
  const group = pickGroup;
  closePick();
  if (group === 'k') {
    /* 库街区没有扫码——选完游戏进「验证码/Token」绑定弹窗，
       绑定结果只写进勾选的游戏 */
    kuroBindTargets = targets.slice();
    startKuroDialog();
    return;
  }
  start(PROVIDER_OF[group], targets);
}

function startMihoyo(){
  openPickModal('m');
}

function startSkland(){
  openPickModal('s');
}

/* ---------- 未绑定入口（2026-11-16）：统一 document 委托 ----------
   目标元素都在动态重渲染区（游戏概览卡 / 实时体力空态），逐个绑会被
   innerHTML 冲掉。data-bind 落点 = 账号页 + 选卡弹窗（forced 只勾本次
   这一款，沿用凭证行直达语义，绝不触碰监控开关）；平台归属查选卡弹窗
   现成的 name=m/s/k 分组，不另造映射。 */
document.addEventListener('click', function(e){
  if (!e.target.closest) return;
  if (e.target.closest('#live-go-bind')) { switchTab('account'); return; }
  const link = e.target.closest('a[data-bind]');
  if (!link) return;
  const gid = link.getAttribute('data-bind');
  switchTab('account');
  const group = ['m', 's', 'k'].find(function(g){
    return document.querySelector('input[name="' + g + '"][value="' + gid + '"]');
  });
  if (group) openPickModal(group, [gid]);
});

function showError(msg){
  const stage = document.getElementById('stage');
  stage.hidden = false;
  const badge = document.getElementById('badge');
  badge.textContent = '失败'; badge.className = 'badge err';
  document.getElementById('msg').textContent = msg;
  document.getElementById('qrbox').innerHTML = '<span class="ph">未能创建二维码</span>';
}

/* 扫码轮询的会话代数：reset()/重新 start() 时 +1。在途 fetch 杀不掉——
   响应回来先对代数，旧代的直接作废，否则刚关掉的浮层会被旧响应弹回来、
   新旧两条轮询链还会并存（频率翻倍 + 旧会话覆盖新会话渲染）。 */
let pollEpoch = 0;
let lastTargets = [];   // 最近一次扫码绑定的目标游戏（#78 当场验货用）

function poll(epoch){
  const my = epoch;
  fetch('/api/state?sid=' + encodeURIComponent(sid))
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (my !== pollEpoch) return;   // 旧代在途响应：作废
      render(d);
      if (d.state === 'done' || d.state === 'error') {
        setBusy(false);
        loadAccounts();
        /* 当场验货（#78）：绑定成功（非 error）就对新绑定的游戏各发一次只读查询 */
        if (d.state === 'done') probeBinding(lastTargets, 'dialog');
        return;
      }
      timer = setTimeout(poll, 1000, my);
    })
    .catch(function(){ if (my === pollEpoch) timer = setTimeout(poll, 2000, my); });
}

function reset(){
  pollEpoch += 1;                     // 在途响应全部作废
  if (timer) { clearTimeout(timer); timer = null; }
  sid = null;
  setBusy(false);
  document.getElementById('stage').hidden = true;
  document.getElementById('qrbox').innerHTML = '<span class="ph">二维码准备中…</span>';
  document.getElementById('detail').hidden = true;
  const pb = document.getElementById('probe');
  if (pb) pb.remove();   // 上一轮的当场验货行不留给新会话
}

/* 「关于·检查更新」（2026-11-07，VS Code/Win11 范式：查更新放版本信息旁）：
   点击侧栏版本行 → /api/update（refresh=1 强制联网）→ toast 三态结果 */
let _updateChecking = false;
function checkUpdate(){
  if (_updateChecking) return;              // 防连点
  _updateChecking = true;
  const btn = document.getElementById('ver-line');
  const label = btn ? btn.querySelector('.foot-txt') : null;
  const old = label ? label.textContent : '';
  if (label) label.textContent = '检查中…';
  fetch('/api/update?refresh=1')
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (!d || !d.ok) {
        toast((d && d.message) || '检查失败：网络不可用', true);
        return;
      }
      if (d.has_update) {
        // 有新版：弹窗展示公告+双下载渠道（2026-11-15，替代旧 toast+直跳——
        // 学习 MFAAvalonia 公告范式 + MirrorChyan 官方「无 url 落回原有源」规范）
        openUpdateModal(d);
      } else {
        /* 文案以服务端为准（2026-11-13）：Gitee 备用通道数据落后时是
           「无法确认」而不是「已最新」，不能在前端硬编码掩盖 */
        toast(d.message || ('已是最新版本（v' + d.current + '）'));
      }
    })
    .catch(function(e){ toast('检查失败：' + e, true); })
    .finally(function(){
      _updateChecking = false;
      if (label) label.textContent = old;
    });
}
document.getElementById('ver-line').addEventListener('click', checkUpdate);

/* 安装黑暗期进度（2026-11-15）：VERYSILENT 无 UI 且壳已死 API 断——
   时间基平滑推进+阶段文案，诚实标注「预计」；业界（Chrome/Edge 重启更新期）同款 */
function updInstallProgress(){
  const fill = document.getElementById('inst-fill');
  const txt = document.getElementById('inst-stage');
  if (!fill || !txt) return;
  /* 2026-11-23 逐行审修（BUG G）：原来 20 秒就提示「请检查是否已启动」，
     但 Updater 现在有 5 轮启动重试（最坏 ~50s）＋覆盖耗时，总时长可达
     90 秒——过早暗示失败会误导用户去手动开第二个实例（触发单实例互斥，
     反而更糟）。阶段表拉长到 90 秒，且措辞保持"正在"语义不催用户。 */
  const stages = [
    [0,   8,  '连接安装器…'],
    [1.5, 20, '关闭运行中的应用…'],
    [3,   34, '复制新版本文件（预计 10 秒左右）…'],
    [14,  62, '重启应用…'],
    [25,  78, '等待应用就绪…'],
    [45,  88, '仍在启动中（网络盘或安全软件可能拖慢）…'],
    [70,  93, '马上就好…'],
  ];
  const t0 = Date.now();
  const tick = function(){
    const el = (Date.now() - t0) / 1000;
    let pct = 96, msg = '即将完成…';
    for (const s of stages) { if (el < s[0]) { pct = s[1]; msg = s[2]; break; } }
    fill.style.width = pct + '%';
    txt.textContent = '预计进度 ' + pct + '% · ' + msg;
    if (el < 90) setTimeout(tick, 300);
    else txt.textContent = '即将完成…（超过 90 秒仍在启动，可稍候或在任务栏查看）';
  };
  tick();
}

/* 更新结果确认（2026-11-23 重做：状态单源在后端）：
   不再读前端 localStorage 标记，改为 GET /api/update/result 消费后端一次性
   结果（后端 take_update_result 读后即清）。幂等语义保留——拿不到结果
   （引擎未就绪）不报错，下次页面加载再试（原 BUG A 教训）。
   后端无 result 时 present=false，本 IIFE 静默返回（绝大多数启动）。 */
(function(){
  fetch('/api/update/result').then(function(r){ return r.json(); }).then(function(d){
    if (!d || !d.ok || !d.present || !d.result) return;   // 无结果：静默
    const result = d.result;
    if (result.ok) {
      toast('✓ 已成功更新到 v' + (result.version || d.current) + '，欢迎回来');
    } else {
      toast('更新未完成（当前仍是 v' + (d.current || '') + '）——可重新检查更新后安装，或到下载页手动安装', true);
    }
  }).catch(function(){ /* 引擎未就绪：后端 result 保留，下次页面加载重判 */ });
})();

/* 发现新版本弹窗（2026-11-15 双渠道版）：公告+下载途径选择。
   数据来自 /api/update 现有字段（notes/assets），零后端改动；
   渠道按钮写死两仓 releases/latest 页——不依赖检查通道（Gitee 通道
   检查成功时 d.url 指向 Gitee，写死才两边都稳）；Mirror酱接入后
   在此加第三个渠道按钮。公告轻剥 markdown 符号（井号标题、星号加粗、
   反引号），纯文本展示——MFAAvalonia 的 Markdown 渲染器是完整公告
   系统才需要 */
function openUpdateModal(d){
  window.__updateInfo = d;
  updDlReset();   // 下载区三态复位（上次任务的状态不残留）
  document.getElementById('upd-latest').textContent = 'v' + d.latest;
  document.getElementById('upd-cur').textContent =
    '当前 v' + d.current + (d.published_at ? (' · 发布于 ' + String(d.published_at).slice(0, 10)) : '');
  const notes = String(d.notes || '')
    .replace(/^#{1,6}\s*/gm, '').replace(/\*\*|`/g, '').trim();
  // 公告首行去重：首行若只是版本号（与标题重复）则跳过，不白占一行
  const nl = notes.indexOf('\n');
  const head = nl !== -1 ? notes.slice(0, nl).trim() : '';
  const body = head && head.replace(/\s/g, '').indexOf('v' + d.latest) !== -1
    ? notes.slice(nl + 1).trim() : notes;
  const box = document.getElementById('upd-notes');
  box.textContent = body || '（本次更新暂无说明）';
  box.hidden = !body;
  // 只显示 zip 更新包（2026-11-22 staged 改造：一键安装装的就是 zip，
  // HopOnUpdater 只解 zip；Setup.exe 仅首装/手动装用，不在此展示）
  const pkgs = (d.assets || []).filter(function(a){
    return /\.zip$/i.test(String(a.name || ''));
  }).map(function(a){
    return String(a.name || '') + ' ' + ((a.size || 0) / 1048576).toFixed(1) + 'MB';
  });
  document.getElementById('upd-pkg').textContent =
    pkgs.length ? ('更新包 ' + pkgs.join('　·　')) : '';
  document.getElementById('update-modal').hidden = false;
}
function closeUpdateModal(){
  document.getElementById('update-modal').hidden = true;
  updDlReset();   // 关弹窗停轮询（下载任务在后端继续跑也不刷 UI）
}

/* 站内下载+一键安装按钮绑定（addEventListener 纪律；元素在全局弹窗区）。
   2026-11-23 重做：删掉历史残留的 upd-dl-open（死 DOM，从未显示过）。
   一键更新只有主按钮 upd-dl-btn「下载并安装更新」一个入口。 */
(function(){
  const btn = document.getElementById('upd-dl-btn');
  if (btn) btn.addEventListener('click', updDlStart);
})();

/* 站内下载（2026-11-15）：引擎代理下载+SHA-256 校验+引导安装。
   通道实测：Gitee 直连 14.6MB@1.9MB/s（主），GitHub 慢（备）——
   通道顺序在后端 _asset_urls。三态 UI：按钮→进度→完成。
   不自动安装：装/换血是 #20 后续能力，v1 只保证「包到本地且校验通过」 */
let _updDlTimer = null;
let _updDonePolls = 0;   // done 态连续轮询计数（15s 兜底见 updDlPoll）
function updDlReset(){
  if (_updDlTimer) { clearTimeout(_updDlTimer); _updDlTimer = null; }
  _updDonePolls = 0;
  const btn = document.getElementById('upd-dl-btn');
  btn.hidden = false;
  btn.disabled = false;
  btn.textContent = '下载并安装更新';
  document.getElementById('upd-dl-prog').hidden = true;
}
function updDlPick(){
  const d = window.__updateInfo || {};
  /* 2026-11-20 改选 zip：静默安装链（HopOnUpdater）只解 zip 包
     （ZipFile.ExtractToDirectory），Setup.exe 是 Inno 交互向导产物，
     Updater 消费不了——此前选 exe 导致「立即安装」链路天然不可用。 */
  const pkg = (d.assets || []).find(function(a){
    return /\.zip$/i.test(String(a.name || ''));
  }) || { name: 'HopOn_v' + d.latest + '_Windows_x64.zip' };
  return { version: d.latest, asset: pkg.name, size: pkg.size };
}
function updDlStart(){
  const pick = updDlPick();
  updDlReset();
  _updStage = 'downloading';   // 单源静默闸：本地先置，后端 poll 随后校准
  const btn = document.getElementById('upd-dl-btn');
  btn.disabled = true;
  btn.textContent = '准备下载…';
  document.getElementById('upd-dl-prog').hidden = false;
  postJSON('/api/update/download', pick).then(function(d){
    if (!d || !d.ok) {
      _updStage = 'idle';      // 发起失败：后端不会推进，静默闸自然解除
      updDlReset();
      toast((d && d.message) || '下载发起失败', true);
      return;
    }
    updDlPoll();
  }).catch(function(){ _updStage = 'idle'; updDlReset(); toast('无法连接本地服务', true); });
}
/* done→自动接安装（单按钮贯穿全流程）；error→按钮复位+toast */
function updDlAutoInstall(){
  document.getElementById('upd-dl-prog').hidden = true;
  const btn = document.getElementById('upd-dl-btn');
  btn.hidden = false;
  btn.disabled = true;
  btn.textContent = '正在静默安装… 应用将自动重启';
  /* 连接类失败重试 2 次（2026-11-22 朋友机实证：引擎巡检期响应瞬时变慢）；
     端点已应答（HTTP 错误码）不重试——那是确定性失败。 */
  let installTries = 0;
  const postInstall = function(){
    installTries++;
    /* 2026-11-23 致命根因（朋友机诊断包实锤）：fetch 默认 GET！此处漏了
       method:'POST'，导致点「立即安装」时前端一直在发 GET /api/update/install
       → 引擎 404 → 走失败分支弹 toast。POST 从未到达，所有安装逻辑
       （staged 替换/Updater/自动重启）全都不会执行。 */
    fetch('/api/update/install', { method: 'POST' }).then(function(r){ return r.json(); }).then(function(d){
      if (d && !d.ok) {
        /* 单源：install 失败不清本地闸——后端权威文件承载结果，重启后
           /api/update/result 显示。多数失败场景包还在（可续 apply）。 */
        _updStage = 'idle';
        document.getElementById('installing-mask').hidden = true;
        toast(d.error || '安装发起失败', true);
        updDlReset();
        return;
      }
      _updStage = 'installing';      // 单源：引擎即将自杀，本地置安装中闸
      document.getElementById('installing-mask').hidden = false;
      document.getElementById('inst-ver').textContent = 'v' + (window.__updateInfo ? window.__updateInfo.latest : '');
      updInstallProgress();   // 黑暗期时间基进度+阶段文案（业界惯例）
      let tries = 0;
      const probe = function(){
        tries++;
        // 超时兜底必须在失败路径同样生效（2026-11-20 修复）：tries 判定放
        // fetch 之前——引擎装完没被拉起时 fetch 永远走 catch，判定留在
        // then 里黑幕会挂到天荒地老。约 90 秒（1.5s × 60）给手动启动指引。
        /* 2026-11-23 用户裁决「谁更新完还要手动重启」——超时文案已改为
           不把责任推给用户。真正的兜底在壳侧：旧壳退出→Updater 覆盖→
           StartShell 拉起新壳（5 轮重试 + 连续 5 秒存活确认）。
           这里只负责在**引擎先回来**的罕见路径上刷新页面。 */
        if (tries > 60) {
          /* 单源：清本地安装闸（页面即将销毁），但后端权威文件的 result
             由 Updater 写入，重启后 /api/update/result 正确显示——不靠
             前端标记（原 BUG D 的教训是"别在前端清后端事实"，现已无前端事实）。 */
          _updStage = 'idle';
          document.getElementById('installing-mask').hidden = true;
          updDlReset();
          toast('更新已完成，应用正在启动中——稍候会自动打开', true);
          return;
        }
        fetch('/api/update/download').then(function(){
          setTimeout(function(){ location.reload(); }, 800);
        }).catch(function(){ setTimeout(probe, 1500); });
      };
      setTimeout(probe, 6000);
    }).catch(function(){
      /* 连接类失败重试 2 次（引擎巡检期响应瞬时变慢）；端点已应答不重试 */
      if (installTries < 3) { setTimeout(postInstall, 1200 * installTries); return; }
      updDlReset();
      toast('无法连接本地服务', true);
    });
  };
  postInstall();
}
function updDlPoll(){
  fetch('/api/update/download').then(function(r){ return r.json(); }).then(function(d){
    const st = d.stage || 'idle';
    _updStage = st;                    // 单源：后端 stage 驱动静默闸
    const fill = document.getElementById('upd-dl-fill');
    const txt = document.getElementById('upd-dl-txt');
    if (st === 'downloading') {
      const pct = d.total ? Math.min(100, Math.round(d.bytes / d.total * 100)) : 0;
      fill.style.width = pct + '%';
      txt.textContent = (d.message || '下载中') + ' ' + pct + '% · ' +
        ((d.speed || 0) / 1048576).toFixed(1) + 'MB/s';
      _updDlTimer = setTimeout(updDlPoll, 500);
    } else if (st === 'verify') {
      fill.style.width = '100%';
      txt.textContent = d.message || '校验 SHA-256…';
      _updDlTimer = setTimeout(updDlPoll, 500);
    } else if (st === 'staging') {
      // 运行期解压准备：引擎校验通过后解压到暂存区，安装期只剩纯覆盖
      fill.style.width = '100%';
      txt.textContent = d.message || '解压准备更新…';
      _updDlTimer = setTimeout(updDlPoll, 500);
    } else if (st === 'staged' && d.sha_ok) {
      // 暂存就绪→接静默安装；停轮询链防二次 install
      if (_updDlTimer) { clearTimeout(_updDlTimer); _updDlTimer = null; }
      updDlAutoInstall();
    } else if (st === 'done' && d.sha_ok) {
      // done 等 staged；引擎重启后 staged 失效降级 done 的 15s 兜底转安装
      if (++_updDonePolls > 30) { updDlAutoInstall(); return; }
      _updDlTimer = setTimeout(updDlPoll, 500);
    } else if (st === 'error') {
      /* 单源：error 时清本地 stage 闸（后端状态已是事实源，前端不再维护
         跨进程标记）。失败结果由后端权威文件承载，重启后取 result 显示。 */
      _updStage = 'idle';
      document.getElementById('installing-mask').hidden = true;
      updDlReset();
      toast(d.message || '下载失败', true);
    } else {
      // idle：复位停轮询（避免无限空转）
      if (st === 'idle') { _updStage = 'idle'; updDlReset(); return; }
      _updDlTimer = setTimeout(updDlPoll, 800);
    }
  }).catch(function(){ _updDlTimer = setTimeout(updDlPoll, 1200); });
}

function refreshNotice(){
  fetch('/api/env').then(function(r){ return r.json(); }).then(function(d){
    /* 左下角版本号：以 /api/env 的 version 为准（HTML 里不再写死数字）。
       拿不到就保持空（2026-11-20 删「· 本地运行」后缀——永远为真零信息量，
       引擎未应答的罕见态下版本行短暂空白，不误导）。 */
    const ver = document.getElementById('ver-line');
    const label = ver ? ver.querySelector('.foot-txt') : null;
    if (label && d.version) label.textContent = 'v' + d.version;
    /* 演示模式横幅：出厂 mock 配置时点亮，扫码切换真实数据源后自然消失 */
    const wb = document.getElementById('welcome');
    if (wb) wb.hidden = !d.demo_mode || welcomeDismissed;
    const box = document.getElementById('notice');
    if (!box) return;
    if (d.configured) { box.style.display = 'none'; return; }
    box.style.display = 'block';
    box.innerHTML =
      '<b>尚未配置推送通道</b>，手机收不到提醒。去 <a data-goto="account">「账号与通知」</a> 填写。';
  }).catch(function(){});
}

/* 演示模式横幅的「不再显示」（静态元素，只绑一次；持久化，刷新不回弹） */
var welcomeDismissed = false;
try { welcomeDismissed = localStorage.getItem('rl_welcome_dismissed') === '1'; } catch(e) {}
(function(){
  const x = document.getElementById('welcome-x');
  if (x) x.addEventListener('click', function(){
    welcomeDismissed = true;
    try { localStorage.setItem('rl_welcome_dismissed', '1'); } catch(e) {}
    const w = document.getElementById('welcome');
    if (w) w.hidden = true;
  });
})();

/* ---------- 设备伪装 ---------- */
function renderDevice(d){
  if (!d.ok) { toast(d.message || '读取设备档案失败', true); return; }
  const p = d.profile || {};
  /* 2026-11-01：卡头不再显示当前机型徽章（机型详情只在弹窗内展示） */
  /* 档案字段来自用户粘贴的第三方导出文本（设备伪装页的核心工作流），
     落盘持久化后每次启动都回显——此处必须转义，否则是持久化 XSS */
  document.getElementById('dev-current').innerHTML =
    '当前设备：<b>' + escHtml(p.brand || '?') + ' ' + escHtml(p.model || '?') + '</b>' +
    ' · Android ' + escHtml(p.os_version || '?') +
    ' · OAID <code>' + escHtml(p.oaid || '?') + '</code>' +
    ' · 指纹缓存' + (d.cache_exists ? '存在' : '<b>已清空</b>');
  const resetBtn = document.getElementById('btn-dev-reset');
  if (resetBtn) resetBtn.hidden = !d.custom;
  const proxyBox = document.getElementById('query-proxy');
  if (proxyBox) proxyBox.value = d.proxy || '';
  const proxyHint = document.getElementById('proxy-hint');
  if (proxyHint) proxyHint.textContent = d.proxy
    ? '已配置代理出口，米游社查询将经此连接'
    : '未配置，米游社查询直连';

  const apk = d.apk || {};
  const qrBox = document.getElementById('apk-qr');
  const meta = document.getElementById('apk-meta');
  if (apk.available && apk.qr) {
    qrBox.innerHTML = '<img alt="APK 下载二维码">';
    qrBox.querySelector('img').src = 'data:image/png;base64,' + apk.qr;
    meta.innerHTML =
      '<div class="apk-file"><b>' + escHtml(apk.name) + '</b>' +
      (apk.size_text ? '<span class="dim">' + escHtml(apk.size_text) + '</span>' : '') + '</div>' +
      '<div class="apk-hint">扫码打开下载页，选最新版</div>';
  } else {
    qrBox.innerHTML =
      '<div style="padding:10px 8px;text-align:center">' +
      '<div style="font-size:12px;color:var(--muted);line-height:1.5">二维码不可用</div>' +
      '<button class="btn sm" id="btn-apk-retry" style="margin-top:6px">生成下载二维码</button>' +
      '</div>';
    meta.innerHTML = '<span class="warn-t">' + escHtml(apk.message || '未找到 APK') + '</span>';
    const btn = document.getElementById('btn-apk-retry');
    if (btn) btn.addEventListener('click', restartApkService);
  }
}

async function restartApkService(){
  const btn = document.getElementById('btn-apk-retry');
  if (btn) { btn.disabled = true; btn.textContent = '生成中…'; }
  try {
    const d = await postJSON('/api/settings', {});
    const apk = d.apk || {};
    const box = document.getElementById('apk-qr');
    const meta = document.getElementById('apk-meta');
    if (apk.available && apk.qr) {
      box.innerHTML = '<img alt="APK 下载二维码">';
      box.querySelector('img').src = 'data:image/png;base64,' + apk.qr;
      meta.innerHTML =
        '<div class="apk-file"><b>' + escHtml(apk.name) + '</b>' +
        (apk.size_text ? '<span class="dim">' + escHtml(apk.size_text) + '</span>' : '') + '</div>' +
        '<div class="apk-hint">扫码打开下载页，选最新版</div>';
      toast('二维码已更新');
    } else {
      if (btn) { btn.disabled = false; btn.textContent = '生成下载二维码'; }
      meta.innerHTML = '<span class="warn-t">' + escHtml(apk.message || '二维码不可用') + '</span>';
      toast('生成失败：' + (apk.message || ''), true);
    }
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = '生成下载二维码'; }
    toast('生成失败：' + e.message, true);
  }
}

function loadDevice(){
  fetch('/api/device').then(function(r){ return r.json(); })
    .then(renderDevice)
    .catch(function(){ toast('无法读取设备档案', true); });
}

/* =========================== 体力溢出阈值 =========================== */
function renderThresholds(d){
  if (!d || !d.ok) { return; }
  const values = d.values || {};
  const defs = d.defaults || {};
  /* 顺序与 GAME_ORDER 一致（平台分组序，与日常概览/信息查询同口径） */
  ['genshin','starrail','zzz','bh3','arknights','endfield','wuwa','pgr'].forEach(function(gid){
    const box = document.getElementById('resin-' + gid);
    if (!box) return;
    box.value = (values[gid] != null) ? values[gid] : '';
    box.placeholder = (defs[gid] != null) ? String(defs[gid]) : '0';
  });

  const enabled = d.enabled !== false;
  const box = document.getElementById('resin-toggle');
  if (box) box.checked = enabled;

  const item = document.getElementById('acc-resource');
  if (item) item.classList.toggle('is-off', !enabled);

  const hint = document.getElementById('resin-hint');
  if (hint) hint.textContent = '留空用默认值 · 0 = 关闭该游戏';
  refreshSetSummaries();
}

function loadThresholds(){
  fetch('/api/settings').then(function(r){ return r.json(); })
    .then(renderThresholds)
    .catch(function(){
      const hint = document.getElementById('resin-hint');
      if (hint) hint.textContent = '读取失败，请刷新重试';
    });
}

function resinPayload(){
  const box = document.getElementById('resin-toggle');
  return {
    genshin:   document.getElementById('resin-genshin').value,
    starrail:  document.getElementById('resin-starrail').value,
    zzz:       document.getElementById('resin-zzz').value,
    arknights: document.getElementById('resin-arknights').value,
    endfield:  document.getElementById('resin-endfield').value,
    wuwa:      document.getElementById('resin-wuwa').value,
    pgr:       document.getElementById('resin-pgr').value,
    bh3:       document.getElementById('resin-bh3').value,
    enabled:   box ? box.checked : true
  };
}

async function saveThresholds(){
  const btn = document.getElementById('btn-resin-save');
  if (!btn) return;
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = '保存中…';
  try {
    const d = await postJSON('/api/settings', resinPayload());
    if (!d.ok) { toast(d.message || '保存失败', true); return; }
    renderThresholds(d);
    toast(d.message || '已保存');
  } catch (e) {
    toast('保存失败：' + e, true);
  } finally {
    btn.disabled = false; btn.textContent = old;
  }
}

async function toggleResourceAlert(){
  const box = document.getElementById('resin-toggle');
  if (!box) return;
  refreshSetSummaries();          // 开关一动，摘要立即跟随（死命令：同一事件只绑一次）
  const want = box.checked;
  box.disabled = true;
  try {
    // 顺带把输入框里的当前值一起提交，避免开关切换把用户刚改的数字丢掉
    const payload = resinPayload();
    payload.enabled = want;
    const d = await postJSON('/api/settings', payload);
    if (!d.ok) {
      box.checked = !want;
      toast(d.message || '设置失败', true);
      return;
    }
    renderThresholds(d);
    toast(want ? '已开启体力溢出提醒' : '已关闭体力溢出提醒（阈值已保留）');
  } catch (e) {
    box.checked = !want;
    toast('设置失败：' + e, true);
  } finally {
    box.disabled = false;
  }
}

document.getElementById('btn-resin-save').addEventListener('click', saveThresholds);

async function saveDevice(){
  const btn = document.getElementById('btn-dev-save');
  const text = document.getElementById('dev-text').value;
  if (!text.trim()) { toast('请先粘贴设备信息', true); return; }
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = '保存中…';
  try {
    const d = await postJSON('/api/device', { text: text });
    if (!d.ok) { toast(d.message || '保存失败', true); return; }
    renderDevice(d);
    document.getElementById('dev-text').value = '';
    toast(d.message || '设备指纹已替换，请重新扫码');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (e) {
    toast('保存失败：' + e, true);
  } finally {
    btn.disabled = false; btn.textContent = old;
  }
}

async function resetDevice(){
  if (!confirm('删除手动粘贴的设备档案，回到随机机型？删掉后需要重新扫码。')) return;
  try {
    const d = await postJSON('/api/device/reset', {});
    if (!d.ok) { toast(d.message || '恢复失败', true); return; }
    renderDevice(d);
    toast(d.message || '已切回随机设备');
  } catch (e) {
    toast('恢复失败：' + e, true);
  }
}

async function shuffleDevice(){
  if (!confirm('换一台设备？会换掉机型和 OAID，旧指纹作废，下次查询用新的。')) return;
  const btn = document.getElementById('btn-dev-shuffle');
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = '切换中…';
  try {
    const d = await postJSON('/api/device/shuffle', {});
    if (!d.ok) { toast(d.message || '换设备失败', true); return; }
    renderDevice(d);
    const p = d.profile || {};
    toast('已换到 ' + (p.brand || '') + ' ' + (p.model || '') + (d.label ? '（' + d.label + '）' : ''));
  } catch (e) {
    toast('换设备失败：' + e, true);
  } finally {
    btn.disabled = false; btn.textContent = old;
  }
}

/* =========================== 通知绑定 =========================== */
const CHANNELS = ['serverchan', 'qmsg'];

function hintText(it){
  if (!it.has_key && !it.enabled) return '未配置';
  if (!it.has_key) return '已启用，但没有 Key';
  if (!it.in_channels) return 'Key 已保存，未启用';
  return '已配置并生效';
}

/* 渠道列表名字右侧的状态指示：Key 输入框有值 → 绿点「已配置」，无值 → 灰点「未配置」。
   数据源是输入框本身：输入时实时变化，服务端数据落框后也走这里统一刷新。 */
function updateChState(name){
  const box = document.getElementById(name + '-key');
  const dotEl = document.getElementById('ch-dot-' + name);
  const stateEl = document.getElementById('ch-state-' + name);
  if (!box || !dotEl || !stateEl) return;
  const has = String(box.value || '').trim().length > 0;
  dotEl.className = 'ch-dot' + (has ? ' ok' : '');
  stateEl.textContent = has ? '已配置' : '未配置';
}

function renderPush(d){
  CHANNELS.forEach(function(name){
    const it = (d.items || {})[name] || {};
    const box = document.getElementById(name + '-key');
    const en = document.getElementById(name + '-enabled');
    const hint = document.getElementById(name + '-hint');
    if (!box || !en || !hint) return;
    box.dataset.masked = it.masked || '';
    box.value = it.masked || '';
    box.placeholder = it.has_key ? ''
      : (name === 'serverchan' ? 'SCT 开头的 SendKey' : 'Qmsg 酱的 key');
    en.checked = !!it.enabled;
    hint.innerHTML = hintText(it);
  });
  renderAlwaysNotify(d.always_notify);

  // 左栏渠道列表：名字右侧指示器 = 输入框是否有值（配置明细仍在编辑区 hint 里）
  CHANNELS.forEach(function(name){ updateChState(name); });
  refreshNotice();
}

function loadPush(){
  fetch('/api/push').then(function(r){ return r.json(); }).then(function(d){
    if (!d.ok) { toast(d.message || '读取配置失败', true); return; }
    renderPush(d);
  }).catch(function(){ toastConn('无法连接本地服务'); });
}

/* ---------- 三区结构：渠道列表切换 + 最近推送记录 ---------- */
const CHANNEL_NAMES = {
  serverchan: 'Server酱（微信）',
  qmsg: 'Qmsg 酱（QQ）'
};
let selChannel = 'serverchan';

function selectChannel(name){
  if (!CHANNEL_NAMES[name]) return;
  selChannel = name;
  document.querySelectorAll('.ch-item').forEach(function(el){
    el.classList.toggle('on', el.dataset.ch === name);
  });
  /* ≥1000px（最大化窗口）两渠道并排显示，切换不生效也不该藏任何一个
     （优化清单 #14）；<1000px 保持原有切换行为 */
  const sideBySide = window.matchMedia('(min-width:1000px)').matches;
  document.getElementById('ed-serverchan').hidden = !sideBySide && name !== 'serverchan';
  document.getElementById('ed-qmsg').hidden = !sideBySide && name !== 'qmsg';
  // 标题固定为「通知绑定」（2026-11-06 用户要求）：当前渠道名由上方分段控件
  // 高亮显示，标题跟随渠道改名属于重复信息，也让卡片标题位置不断跳动。
  document.getElementById('ed-title').innerHTML =
    '通知绑定' +
    ' <span class="q" data-tip="已保存的 Key 只显示开头和结尾几位（防止被偷看）。不动输入框就是保持原样；清空后点保存=删除这个 Key"></span>';
}

document.querySelectorAll('.ch-item').forEach(function(el){
  el.addEventListener('click', function(){ selectChannel(this.dataset.ch); });
});

function collectPush(){
  const out = {};
  CHANNELS.forEach(function(name){
    const box = document.getElementById(name + '-key');
    const en = document.getElementById(name + '-enabled');
    out[name] = { enabled: en.checked, key: box.value };
  });
  const an = document.getElementById('always-notify');
  if (an) out.always_notify = an.checked;
  return out;
}

async function savePush(){
  const btn = document.getElementById('btn-save');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '保存中…';
  try {
    const d = await postJSON('/api/push', collectPush());
    if (!d.ok) { toast(d.message || '保存失败', true); return; }
    renderPush(d);
    /* 推送预览卡已随记录卡合并删除，徽章 loadPushPreview 一并退役 */
    const tr = document.getElementById('test-result');
    if (tr) tr.hidden = true;
    toast(d.message || '保存成功');
  } catch (e) {
    toast('保存失败：' + e, true);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

/* ---------- 完成也推送（开关已迁到「定时与状态 → 开机与提醒行为」卡
   acc-alwaysnotify；id 保持 always-notify：collectPush/test_push 与 renderPush
   回填零改动）。开关自带即时保存：update_push_config 对缺省通道"完全不动"，
   只带 always_notify 的部分 payload 是官方支持的用法。 ---------- */
function renderAlwaysNotify(v){
  const an = document.getElementById('always-notify');
  if (!an) return;
  an.checked = !!v;
  setSum('alwaysnotify', an.checked ? '已开启' : '未开启',
         an.checked ? '全部完成也会推送一条平安通知' : '仅在存在未完成项时推送');
}

function loadAlwaysNotify(){
  fetch('/api/push').then(function(r){ return r.json(); }).then(function(d){
    if (d.ok) renderAlwaysNotify(d.always_notify);
  }).catch(function(){ /* 静默：/api/push 失败时 loadPush 的 toast 已报错，本摘要等任一次成功渲染跟进 */ });
}

const anSelfSave = document.getElementById('always-notify');
if (anSelfSave) anSelfSave.addEventListener('change', async function(){
  const want = this.checked;
  this.disabled = true;
  try {
    const d = await postJSON('/api/push', { always_notify: want });
    if (!d.ok) { this.checked = !want; toast(d.message || '设置失败', true); return; }
    renderAlwaysNotify(this.checked);
    toast(want ? '已开启：全部完成也推送平安通知' : '已关闭：仅在存在未完成项时推送');
  } catch (e) {
    this.checked = !want;
    toast('设置失败：' + e, true);
  } finally {
    this.disabled = false;
  }
});

/* ---------- 免打扰时段（acc-quiet，定时页开机与提醒卡）：窗口内推送
   顺延到时段结束（触发条件会自然重现，明早自动补推）。开关即时保存，
   时段两个输入框走「保存时段」按钮一起提交。 ---------- */
function renderQuiet(enabled, start, end){
  const box = document.getElementById('quiet-toggle');
  if (!box) return;
  box.checked = !!enabled;
  const s = document.getElementById('quiet-start');
  const e = document.getElementById('quiet-end');
  if (s && document.activeElement !== s) s.value = start || '23:00';
  if (e && document.activeElement !== e) e.value = end || '08:00';
  setSum('quiet', enabled ? ((start || '23:00') + '-' + (end || '08:00')) : '已关闭',
         enabled ? '时段内推送顺延，明早自动补推' : '仅在存在未完成项时推送');
}

function loadQuiet(){
  fetch('/api/push').then(function(r){ return r.json(); }).then(function(d){
    if (d.ok) renderQuiet(d.quiet_enabled, d.quiet_start, d.quiet_end);
  }).catch(function(){ /* 静默：/api/push 失败时其它通道的 toast 已报错 */ });
}

async function toggleQuiet(){
  const box = document.getElementById('quiet-toggle');
  const want = box.checked;
  box.disabled = true;
  try {
    const d = await postJSON('/api/push', { quiet_enabled: want });
    if (!d.ok) { box.checked = !want; toast(d.message || '设置失败', true); return; }
    renderQuiet(d.quiet_enabled, d.quiet_start, d.quiet_end);
    toast(want ? '已开启免打扰：时段内推送顺延' : '已关闭免打扰');
  } catch (e) {
    box.checked = !want;
    toast('设置失败：' + e, true);
  } finally {
    box.disabled = false;
  }
}

async function saveQuiet(){
  const btn = document.getElementById('btn-quiet-save');
  const s = document.getElementById('quiet-start').value;
  const e = document.getElementById('quiet-end').value;
  btn.disabled = true;
  btn.textContent = '保存中…';
  try {
    const d = await postJSON('/api/push', { quiet_start: s, quiet_end: e });
    if (!d.ok) { toast(d.message || '设置失败', true); return; }
    renderQuiet(d.quiet_enabled, d.quiet_start, d.quiet_end);
    toast('免打扰时段已更新：' + d.quiet_start + '-' + d.quiet_end);
  } catch (e) {
    toast('设置失败：' + e, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '保存时段';
  }
}

const quietToggle = document.getElementById('quiet-toggle');
if (quietToggle) quietToggle.addEventListener('change', toggleQuiet);
const quietSave = document.getElementById('btn-quiet-save');
if (quietSave) quietSave.addEventListener('click', saveQuiet);

async function testPush(){
  const btn = document.getElementById('btn-test');
  const box = document.getElementById('test-result');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '发送中…';
  box.hidden = true;
  try {
    const d = await postJSON('/api/test_push', collectPush());
    if (!d.ok) { toast(d.message || '发送失败', true); return; }
    const rows = (d.results || []).map(function(x){
      return '<div><span class="' + (x.ok ? 'i-ok' : 'i-no') + '">' +
             (x.ok ? '✓' : '✗') + '</span>' + escHtml(x.label) + ' — ' + escHtml(x.message) + '</div>';
    }).join('');
    box.innerHTML = '<div class="res">' + rows + '</div>';
    box.hidden = false;
    const allOk = (d.results || []).every(function(x){ return x.ok; });
    toast(allOk ? '测试消息已发出' : '部分通道发送失败', !allOk);
  } catch (e) {
    toast('发送失败：' + e, true);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

CHANNELS.forEach(function(name){
  const box = document.getElementById(name + '-key');
  if (!box) return;
  /* 死命令：只允许 addEventListener。Tab 切换只切 display 不重建 DOM，
     这段在页面加载时只执行一次；dataset 闸门兜底，重复调用不会叠加监听器 */
  if (box.dataset.chBound) return;
  box.dataset.chBound = '1';
  box.addEventListener('focus', function(){
    if (box.value && box.value === box.dataset.masked) box.select();
  });
  box.addEventListener('input', function(){ updateChState(name); });
  box.addEventListener('change', function(){ updateChState(name); });
});

document.getElementById('btn-save').addEventListener('click', savePush);
document.getElementById('btn-test').addEventListener('click', testPush);

/* =========================== 定时与状态 =========================== */
/* 重排避让：拖动圆点期间（以及松手后等保存往返的 1.5 秒）跳过轮询重排。
   用时刻而非布尔标志——即使 pointerup 丢失也会在 30 秒内自过期，不会把页面冻死。 */
var rlDragBeginAt = 0;          // >0 = 正在拖动，值为起拖时刻
var rlDropGraceUntil = 0;       // 松手后的短暂避让截止时刻
function rlRenderHeld(){
  if (rlDragBeginAt) {
    if (Date.now() - rlDragBeginAt < 30000) return true;
    rlDragBeginAt = 0;          // 僵死状态，放行
  }
  return Date.now() < rlDropGraceUntil;
}
function renderDaemon(st){
  const dot = document.getElementById('d-dot');
  const badge = document.getElementById('d-state');
  const running = !!st.running;
  /* 心跳点两态：绿点呼吸 = 运行，灰点静止 = 停止（底色交给 .dot/.dot.on，不再写内联） */
  dot.className = 'dot' + (running ? ' on' : '');
  badge.textContent = running ? '运行中' : '已停止';
  badge.className = 'badge' + (running ? '' : ' err');

  hbState.running = running;
  hbState.startedAtRaw = String(st.started_at || '');
  hbState.startedAt = parseStamp(hbState.startedAtRaw);
  hbState.times = Array.isArray(st.check_times) ? st.check_times.slice() : [];

  /* PID 从行内撤下（对用户无意义），悬浮「运行中」徽章可看——排障入口保留 */
  badge.title = st.pid ? 'PID ' + st.pid : '';
  const heart = document.getElementById('d-heart');
  if (heart) {
    heart.textContent = (st.heartbeat_age != null)
      ? Math.round(st.heartbeat_age) + ' 秒前' : '-';
  }

  const last = st.last_run || {};
  document.getElementById('d-last').textContent =
    last.at ? (last.exit === 0 ? '成功' : '退出码 ' + last.exit) + ' · ' + shortStamp(last.at)
            : '还没跑过';
  /* 拨杆开关（2026-11-12 用户裁决：启动/停止合一）跟随真实运行态；
     操作进行中由 daemonBusy 守卫，不让 3s 轮询把拨杆翻走 */
  const dt = document.getElementById('daemon-toggle');
  if (dt && !daemonBusy) dt.checked = running;

  /* 心跳显示统一入口：按状态起/停 timer，并立即刷新一次
     （从暂停恢复为运行时马上出数，不等下一个 30 秒 tick） */
  if (running) startHeartbeat(); else stopHeartbeat();
  tickHeartbeat();
}

function shortStamp(text){
  // "2026-10-27 01:23:43" -> "10-27 01:23"
  const m = String(text || '').match(/^\d{4}-(\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  return m ? (m[1] + ' ' + m[2]) : String(text || '');
}

function renderSchedule(d, force){
  if (!d.ok) { toast(d.message || '读取失败', true); return; }
  /* 拖动圆点期间不许重排：定时页每 3 秒轮询一次，renderRuler 是整块 innerHTML 重建，
     手里那个圆点节点会被摘掉，新画的圆点用的是服务端还没保存的旧时间 —— 表现为
     「拖一两秒就闪回原位」。这里直接跳过整次渲染；force=true 只给保存成功后那次用。
     用时间戳而非布尔标志：万一没收到 pointerup 也不会把整页冻死（30 秒自过期）。 */
  if (!force && rlRenderHeld()) return;
  const times = d.times || [];
  const box = document.getElementById('d-times');
  if (!times.length) {
    box.innerHTML = '<span class="chip empty">还没有时间点</span>';
  } else {
    box.innerHTML = times.map(function(t){
      return '<span class="chip">' +
        '<span class="chip-time" data-edit="' + t + '" title="点击修改时间">' + t + '</span>' +
        '<button title="删除" data-remove="' + t + '">×</button></span>';
    }).join('');
  }
  /* 周常统一提醒（#2 2026-11-27）：开关状态 + 独立时刻列表 */
  const wToggle = document.getElementById('weekly-toggle');
  const wSum = document.getElementById('sum-weekly');
  const wTimes = d.weekly_reminder_times || [];
  if (wToggle) wToggle.checked = !!d.weekly_reminder_enabled;
  if (wSum) wSum.textContent = d.weekly_reminder_enabled ? '已开启' : '已关闭';
  const wBox = document.getElementById('weekly-times');
  if (wBox) {
    wBox.innerHTML = wTimes.length
      ? wTimes.map(function(t){
          return '<span class="chip">' +
            '<span class="chip-time">' + t + '</span>' +
            '<button title="删除" data-weekly-remove="' + t + '">×</button></span>';
        }).join('')
      : '<span class="chip empty">留空=只随日常推送</span>';
  }
  /* cron-job.org「next runs」范式：今天还剩哪几轮由服务端算好带来
     （today_next，服务器时钟口径）；字段缺失（后端未换血）时静默隐藏 */
  const tn = document.getElementById('today-next');
  if (tn) {
    if (!d.today_next) {
      tn.hidden = true;
    } else if (d.today_next.length) {
      tn.textContent = '今天还有 ' + d.today_next.length + ' 轮：' + d.today_next.join('、');
      tn.hidden = false;
    } else {
      tn.textContent = '今天的时间点都已跑完';
      tn.hidden = false;
    }
  }
  renderRuler(times);
  document.getElementById('d-count').textContent = times.length + ' 个';
  /* 「下次巡查」2026-11-16 起只由 renderNextRun（心跳驱动）写 #d-next，
     这里不再重复写——双写者会在 3s 轮询下互相覆盖造成闪烁 */

  // 参与检查的账号：只给数量，完整清单走 title（来自后端，不写死）
  const gamesBox = document.getElementById('d-games');
  if (gamesBox) {
    const infos = d.accounts_info || [];
    if (!infos.length) {
      gamesBox.textContent = '无';
      gamesBox.title = '还没有启用任何游戏';
    } else {
      gamesBox.textContent = infos.length + ' 个';
      gamesBox.title = infos.map(function(it){
        return (it.name || it.id) + (it.nickname ? '（' + it.nickname + '）' : '');
      }).join('\n');
    }
  }

  renderCatchUp(d);
  renderDaemon(d.daemon || {});
  renderBgRefresh(d);
  renderActivitySwitch(d.activity_alert_enabled, d.activity_alert_days,
                       d.activity_deadline_tiers);
}

/* 后台静默刷新：config.app.bg_refresh_enabled（总开关）+ bg_refresh_overrides
   （每款覆盖 {enabled, interval}；未覆盖用族默认 米/库 60、森 180，2026-11-13） */
const BGR_ORDER = ['genshin', 'starrail', 'zzz', 'arknights', 'endfield', 'wuwa', 'pgr', 'bh3'];
const BGR_DEFAULT = { genshin: 60, starrail: 60, zzz: 60, bh3: 60,
  wuwa: 60, pgr: 60, arknights: 180, endfield: 180 };
let bgrOverrides = {};
let bgrLastPayload = null;   // 最近一次服务端渲染载荷（取消时还原行状态用）

function renderBgRefresh(d){
  const enabled = (d && d.bg_refresh_enabled !== false);
  bgrOverrides = (d && d.bg_refresh_overrides) || {};
  if (d) bgrLastPayload = d;
  const box = document.getElementById('bg-refresh-toggle');
  if (box) box.checked = enabled;
  const item = document.getElementById('acc-bgrefresh');
  if (item) item.classList.toggle('is-off', !enabled);
  setSum('bgrefresh', enabled ? '已开启' : '已关闭', '后台静默刷新');
  const enabledGames = new Set((d && d.enabled_games) || []);
  const grid = document.getElementById('bg-refresh-grid');
  if (grid) {
    grid.innerHTML = BGR_ORDER.map(function(gid){
      const ov = bgrOverrides[gid] || {};
      const on = ov.enabled !== false;
      const min = ov.interval || BGR_DEFAULT[gid] || 60;
      const known = enabledGames.size ? enabledGames.has(gid) : true;
      return '<div class="bgr-row' + (on ? '' : ' is-off') + '">' +
        '<span class="bgr-name">' + escHtml(GAME_LABELS[gid] || gid) +
          (known ? '' : ' <span class="dim">(未启用)</span>') + '</span>' +
        '<label class="toggle"><input type="checkbox" class="bgr-on" data-game="' + gid + '"' +
          (on ? ' checked' : '') + (known ? '' : ' disabled') + '><i></i></label>' +
        '<input type="number" class="bgr-min" data-game="' + gid + '" min="5" max="1440" step="5"' +
          ' value="' + min + '"' + (on && known ? '' : ' disabled') + '>' +
        '<span class="bgr-unit">分钟</span>' +
      '</div>';
    }).join('');
  }
}

async function toggleBgRefresh(){
  const box = document.getElementById('bg-refresh-toggle');
  if (!box) return;
  const want = box.checked;
  box.disabled = true;
  try {
    const d = await postJSON('/api/bg_refresh', { enabled: want });
    if (!d.ok) { box.checked = !want; toast(d.message || '设置失败', true); return; }
    renderBgRefresh(d);
    toast(d.message || (want ? '已开启' : '已关闭'));
  } catch (e) {
    box.checked = !want;
    toast('设置失败：' + e, true);
  } finally {
    box.disabled = false;
  }
}
document.getElementById('bg-refresh-toggle').addEventListener('change', toggleBgRefresh);

/* 每款设置：开启或改间隔=增加查询 → 立即弹风险告知（5 秒门只锁确认）；
   关闭=降低风险，直接落盘不弹窗（2026-11-13 用户裁决） */
document.getElementById('bg-refresh-grid').addEventListener('change', function(e){
  const row = e.target.closest('.bgr-row');
  if (!row) return;
  const gid = e.target.dataset.game;
  if (!gid) return;
  if (e.target.classList.contains('bgr-on')) {
    row.classList.toggle('is-off', !e.target.checked);
    row.querySelector('.bgr-min').disabled = !e.target.checked;
    const merged = mergedOverrides(gid, {
      enabled: e.target.checked,
      interval: clampBgrMin(row.querySelector('.bgr-min').value),
    });
    if (e.target.checked) {
      askBgrisk(merged);   // 开启=增加查询，弹窗
    } else {
      saveBgOverrides(merged);   // 关闭=降低风险，静默落盘
    }
  } else if (e.target.classList.contains('bgr-min')) {
    let v = parseInt(e.target.value, 10);
    if (isNaN(v) || v < 5) v = 5;
    if (v > 1440) v = 1440;
    e.target.value = v;
    const merged = mergedOverrides(gid, {
      enabled: row.querySelector('.bgr-on').checked,
      interval: v,
    });
    askBgrisk(merged);   // 改间隔=改查询频率，弹窗
  }
});

async function saveBgOverrides(merged){
  try {
    const d = await postJSON('/api/bg_refresh', {
      enabled: document.getElementById('bg-refresh-toggle').checked,
      overrides: merged,
    });
    if (!d.ok) { toast(d.message || '保存失败', true); return; }
    renderBgRefresh(d);
  } catch (e) {
    toast('保存失败：' + e, true);
  }
}

function clampBgrMin(v){
  let n = parseInt(v, 10);
  if (isNaN(n) || n < 5) n = 5;
  if (n > 1440) n = 1440;
  return n;
}

function mergedOverrides(gid, change){
  const out = {};
  Object.keys(bgrOverrides).forEach(function(g){
    out[g] = Object.assign({}, bgrOverrides[g]);
  });
  out[gid] = Object.assign({}, out[gid] || {}, change);
  return out;
}

let bgrPending = null;   // 待保存的 overrides（弹窗确认后提交）
let bgrLeft = 0;         // 阅读门倒计时（>0 期间弹窗不可关）

let bgrTimer = null;

function askBgrisk(merged){
  bgrPending = merged;
  bgrLeft = 5;
  if (bgrTimer) clearInterval(bgrTimer);
  document.getElementById('bgrisk-modal').hidden = false;
  const ok = document.getElementById('bgrisk-ok');
  /* 5s 阅读门只锁「确认修改」；取消/✕/遮罩随时可关（2026-11-13 用户裁决） */
  ok.disabled = true;
  ok.textContent = '确认修改（5s）';
  const timer = setInterval(function(){
    bgrLeft -= 1;
    if (bgrLeft > 0) {
      ok.textContent = '确认修改（' + bgrLeft + 's）';
      return;
    }
    clearInterval(timer);
    bgrTimer = null;
    ok.disabled = false;
    ok.textContent = '确认修改';
  }, 1000);
  bgrTimer = timer;
}

function closeBgriskModal(revert){
  if (bgrTimer) { clearInterval(bgrTimer); bgrTimer = null; }
  bgrLeft = 0;
  document.getElementById('bgrisk-modal').hidden = true;
  bgrPending = null;
  if (revert) renderBgRefresh(bgrLastPayload || {});   // 取消=还原行状态
}

document.getElementById('bgrisk-ok').addEventListener('click', async function(){
  if (bgrLeft > 0 || !bgrPending) return;
  const btn = this;
  btn.disabled = true;
  try {
    const d = await postJSON('/api/bg_refresh', {
      enabled: document.getElementById('bg-refresh-toggle').checked,
      overrides: bgrPending,
    });
    if (!d.ok) { toast(d.message || '保存失败', true); return; }
    closeBgriskModal(false);
    renderBgRefresh(d);
    toast('已保存');
  } catch (e) {
    toast('保存失败：' + e, true);
  } finally {
    btn.disabled = false;
  }
});
document.getElementById('bgrisk-cancel').addEventListener('click', function(){
  closeBgriskModal(true);
});
document.getElementById('bgrisk-x').addEventListener('click', function(){
  closeBgriskModal(true);
});
document.getElementById('bgrisk-modal').addEventListener('click', function(e){
  if (e.target === this) closeBgriskModal(true);
});
document.addEventListener('keydown', function(e){
  if (e.key === 'Escape' && !document.getElementById('bgrisk-modal').hidden) {
    closeBgriskModal(true);
  }
});

/* 活动结束提醒：config.app.activity_alert_enabled / activity_alert_days /
   activity_deadline_tiers（三段，2026-11-11 #9） */
function renderActivitySwitch(enabled, days, tiers){
  const on = enabled !== false;
  const box = document.getElementById('activity-toggle');
  if (box) box.checked = on;
  const item = document.getElementById('acc-activity');
  if (item) item.classList.toggle('is-off', !on);
  const num = parseInt(days, 10);
  const input = document.getElementById('activity-days');
  if (input && document.activeElement !== input && !isNaN(num)) input.value = num;
  const tArr = Array.isArray(tiers) ? tiers : [72, 24, 6];
  [1, 2, 3].forEach(function(i){
    const el = document.getElementById('activity-tier-' + i);
    if (el && document.activeElement !== el && tArr[i - 1] !== undefined) {
      el.value = tArr[i - 1];
    }
  });
  refreshSetSummaries();
}

async function toggleActivityAlert(){
  const box = document.getElementById('activity-toggle');
  if (!box) return;
  refreshSetSummaries();          // 开关一动，摘要立即跟随（死命令：同一事件只绑一次）
  const want = box.checked;
  box.disabled = true;
  try {
    // 同 catch_up：开关提交时把天数输入框的当前值带上（非法值留在框里由保存按钮兜）
    const acInput = document.getElementById('activity-days');
    const acParsed = acInput && acInput.value.trim() !== '' ? parseInt(acInput.value, 10) : NaN;
    const acPayload = { enabled: want };
    if (!isNaN(acParsed)) acPayload.days = acParsed;
    const d = await postJSON('/api/activity_alert', acPayload);
    if (!d.ok) { box.checked = !want; toast(d.message || '设置失败', true); return; }
    renderActivitySwitch(d.activity_alert_enabled);
    toast(want ? '已开启活动结束提醒' : '已关闭活动结束提醒');
  } catch (e) {
    box.checked = !want;
    toast('设置失败：' + e, true);
  } finally {
    box.disabled = false;
  }
}

/* 补发：开关 + 窗口数值分别对应 config.app.catch_up_enabled / catch_up_minutes */
let lastCatchUp = { enabled: true, minutes: 180 };

function renderCatchUp(d){
  d = d || {};
  const enabled = d.catch_up_enabled !== false;
  const num = parseInt(d.catch_up_minutes, 10);
  const minutes = isNaN(num) ? 180 : num;
  lastCatchUp = { enabled: enabled, minutes: minutes };

  const input = document.getElementById('catch-up-minutes');
  if (input && document.activeElement !== input) input.value = minutes;

  const box = document.getElementById('catch-up-toggle');
  if (box) box.checked = enabled;

  const item = document.getElementById('acc-catchup');
  if (item) item.classList.toggle('is-off', !enabled);
  refreshSetSummaries();
}

async function toggleCatchUp(){
  const box = document.getElementById('catch-up-toggle');
  if (!box) return;
  refreshSetSummaries();          // 开关一动，摘要立即跟随（死命令：同一事件只绑一次）
  const want = box.checked;
  box.disabled = true;
  try {
    // 顺带把输入框里的当前值一起提交（resin 开关同款口径），别让拨开关吞掉刚输入的数字
    const cuInput = document.getElementById('catch-up-minutes');
    const cuParsed = cuInput && cuInput.value.trim() !== '' ? parseInt(cuInput.value, 10) : NaN;
    const d = await postJSON('/api/catch_up',
      { minutes: isNaN(cuParsed) ? lastCatchUp.minutes : cuParsed, enabled: want });
    if (!d.ok) {
      box.checked = !want;
      toast(d.message || '设置失败', true);
      return;
    }
    renderCatchUp(d);
    toast(want ? '已开启休眠提醒' : '已关闭休眠提醒（窗口数值已保留）');
  } catch (e) {
    box.checked = !want;
    toast('设置失败：' + e, true);
  } finally {
    box.disabled = false;
  }
}

async function saveCatchUp(){
  const btn = document.getElementById('btn-catch-up');
  const input = document.getElementById('catch-up-minutes');
  const raw = parseInt(input.value, 10);
  /* 空值发 null（服务端语义=回默认 180），不翻译成 0——
     0 是「显式不补发」，与「没填」是两种用户意图，混译会静默关闭补发 */
  let minutes = isNaN(raw) ? null : raw;
  if (minutes != null && minutes < 0) minutes = 0;
  if (minutes != null && minutes > 720) minutes = 720;
  btn.disabled = true;
  try {
    const d = await postJSON('/api/catch_up',
      { minutes: minutes, enabled: lastCatchUp.enabled });
    if (!d.ok) { toast(d.message || '保存失败', true); return; }
    renderCatchUp(d);
    toast(d.message || '已保存');
  } catch (e) {
    toast('保存失败：' + e, true);
  } finally {
    btn.disabled = false;
  }
}

function loadSchedule(){
  fetch('/api/schedule').then(function(r){ return r.json(); })
    .then(renderSchedule)
    .catch(function(){
      /* 持续失败给真状态（3 秒轮询自愈成功后由 renderSchedule 正常回写，不 toast 防刷屏） */
      const st = document.getElementById('d-state');
      if (st) { st.textContent = '连接失败'; st.className = 'badge err'; }
      const tn = document.getElementById('today-next');
      if (tn) tn.hidden = true;
    });
}

/* ========================= 开机自启 ========================= */
function renderAutostart(d){
  const box = document.getElementById('autostart-toggle');
  const badge = document.getElementById('autostart-state');
  const hint = document.getElementById('autostart-hint');
  const supported = !!(d && d.supported);

  if (box) {
    box.checked = !!(d && d.enabled);
    box.disabled = !supported;
  }
  if (badge) {
    /* 2026-11-01 起该元素从 badge 徽章改为 set-sum 值列（与其他四行同款右对齐） */
    if (!supported) {
      badge.textContent = '不支持';
      badge.className = 'set-sum err';
    } else if (d.stale) {
      badge.textContent = '路径已失效';
      badge.className = 'set-sum err';
    } else if (d.enabled) {
      badge.textContent = '已开启';
      badge.className = 'set-sum';
    } else {
      badge.textContent = '未开启';
      badge.className = 'set-sum';
    }
  }
  if (hint) {
    if (!supported) {
      hint.hidden = false;
      hint.textContent = (d && d.message) || '仅支持 Windows';
    } else if (d.stale) {
      hint.hidden = false;
      hint.innerHTML = '注册表路径已失效，关闭开关后重新开启即可刷新。';
    } else {
      /* 正常态无增量信息（副标题已说明），不再占一行 */
      hint.hidden = true;
    }
  }
  refreshSetSummaries();
}

function loadAutostart(){
  fetch('/api/autostart').then(function(r){ return r.json(); })
    .then(renderAutostart)
    .catch(function(){
      const hint = document.getElementById('autostart-hint');
      if (hint) hint.textContent = '读取自启状态失败，刷新页面重试';
    });
}

async function toggleAutostart(){
  const box = document.getElementById('autostart-toggle');
  if (!box) return;
  refreshSetSummaries();          // 开关一动，摘要立即跟随（死命令：同一事件只绑一次）
  const want = box.checked;
  box.disabled = true;
  try {
    const d = await postJSON('/api/autostart', { enable: want });
    if (!d.ok) {
      box.checked = !want;          // 失败就把开关拨回去，别让界面撒谎
      toast(d.message || '设置失败', true);
      renderAutostart(d);
      return;
    }
    renderAutostart(d);
    toast(d.message || (want ? '已开启开机自启' : '已关闭开机自启'));
  } catch (e) {
    box.checked = !want;
    toast('设置失败：' + e, true);
  } finally {
    box.disabled = false;
  }
}

document.getElementById('autostart-toggle')
  .addEventListener('change', toggleAutostart);

/* 抽屉头里的开关：点击只拨开关，不折叠抽屉（2026-11-06）。此前开关嵌在
   <summary> 里，展开阅读时点落到右侧开关区 = 误拨开关并直接写配置/注册表
   ——「开机自启每次打开变关闭」的根因。stopPropagation 后点开关不收抽屉，
   点行其他位置才展开/收起。 */
document.querySelectorAll('.set-head .toggle').forEach(function(label){
  label.addEventListener('click', function(e){ e.stopPropagation(); });
});

document.getElementById('catch-up-toggle')
  .addEventListener('change', toggleCatchUp);

/* 活动提醒提前天数：单独保存，不碰总开关 */
async function saveActivityDays(){
  const input = document.getElementById('activity-days');
  const btn = document.getElementById('btn-activity-days');
  if (!input || !btn) return;
  const raw = input.value;
  const num = parseInt(raw, 10);
  if (isNaN(num) || num < 1 || num > 30) {
    toast('请填 1–30 之间的整数', true);
    return;
  }
  btn.disabled = true;
  try {
    const d = await postJSON('/api/activity_alert', { days: num });
    if (!d.ok) { toast(d.message || '保存失败', true); return; }
    if (document.activeElement !== input) input.value = d.activity_alert_days;
    refreshSetSummaries();
    toast(d.message || ('活动结束前 ' + d.activity_alert_days + ' 天开始提醒'));
  } catch (e) {
    toast('保存失败：' + e, true);
  } finally {
    btn.disabled = false;
  }
}

document.getElementById('btn-activity-days')
  .addEventListener('click', saveActivityDays);

/* 结束推送三段：单独保存，不碰开关与徽章天数（2026-11-11 #9） */
async function saveActivityTiers(){
  const btn = document.getElementById('btn-activity-tiers');
  if (!btn) return;
  const vals = [];
  for (let i = 1; i <= 3; i++) {
    const el = document.getElementById('activity-tier-' + i);
    const num = parseInt(el && el.value, 10);
    if (isNaN(num) || (num !== -1 && (num < 1 || num > 2160))) {
      toast('第 ' + i + ' 档请填 1–2160 或 -1（关闭）', true);
      return;
    }
    vals.push(num);
  }
  btn.disabled = true;
  try {
    const d = await postJSON('/api/activity_alert', { tiers: vals });
    if (!d.ok) { toast(d.message || '保存失败', true); return; }
    const arr = d.activity_deadline_tiers || vals;
    [1, 2, 3].forEach(function(i){
      const el = document.getElementById('activity-tier-' + i);
      if (el && document.activeElement !== el) el.value = arr[i - 1];
    });
    refreshSetSummaries();
    toast(d.message || '三段已保存');
  } catch (e) {
    toast('保存失败：' + e, true);
  } finally {
    btn.disabled = false;
  }
}

document.getElementById('btn-activity-tiers')
  .addEventListener('click', saveActivityTiers);
document.getElementById('resin-toggle')
  .addEventListener('change', toggleResourceAlert);
document.getElementById('activity-toggle')
  .addEventListener('change', toggleActivityAlert);

/* ========================= 手动打卡（2026-11-12） ========================= */
/* 数据单源：/api/custom_dailies（04:00 游戏日界账本在引擎侧）；
   抽屉/报表组/托盘三面同账本，前端零本地持久化 */
let dlState = { items: [], default_template: '' };

async function loadDailies(){
  try {
    const d = await fetch('/api/custom_dailies').then(function(r){ return r.json(); });
    if (d && d.ok) {
      dlState = d;
      renderDailiesList();
      renderManualGroup();
    }
  } catch (e) {
    console.error('手动打卡读取失败', e);
    const box = document.getElementById('dailies-list');
    if (box) box.innerHTML = '<div class="hint">读取失败——<a href="javascript:void(0)" id="dl-retry">点此重试</a>（读取失败≠没有，别急着重加）</div>';
    const r = document.getElementById('dl-retry');
    if (r) r.addEventListener('click', function(ev){ ev.preventDefault(); loadDailies(); });
  }
}

/* 周计划摘要：days=七元布尔（索引 0=周一…6=周日），全真=每天 */
function freqTxt(days){
  if (!Array.isArray(days) || days.length !== 7 || days.every(Boolean)) return '每天';
  const names = ['一','二','三','四','五','六','日'];
  const on = days.map(function(v,i){ return v ? names[i] : null; })
    .filter(function(x){ return !!x; });
  return on.length ? ('每周' + on.join('、')) : '未选日';
}

function collectDays(){
  const out = new Array(7).fill(false);
  document.querySelectorAll('#df-days .wd-chip').forEach(function(b){
    const wd = Number(b.dataset.wd);
    if (wd >= 0 && wd < 7) out[wd] = b.classList.contains('on');
  });
  return out;
}

function setDays(days){
  const arr = (Array.isArray(days) && days.length === 7)
    ? days : new Array(7).fill(true);   // 缺省=每天
  document.querySelectorAll('#df-days .wd-chip').forEach(function(b){
    const wd = Number(b.dataset.wd);
    b.classList.toggle('on', wd >= 0 && wd < 7 ? !!arr[wd] : false);
  });
}

function renderDailiesList(){
  const box = document.getElementById('dailies-list');
  if (!box) return;
  const items = orderGames(dlState.items || [], 'rl-order-dailies');
  if (!items.length) {
    box.innerHTML = '<div class="hint">还没有手动打卡项——点下方「＋ 新增提醒」添加第一个。</div>';
    if (_dailiesSort) { try { _dailiesSort.destroy(); } catch (e) {} _dailiesSort = null; }
  } else {
    box.innerHTML = items.map(function(it){
      const enabled = it.enabled !== false;
      const done = !!it.done_today;
      const resetTxt = (it.reset && it.reset !== '04:00') ? (' · 重置 ' + it.reset) : '';
      const modeTxt = it.mode === 'standalone'
        ? (freqTxt(it.days) + ' · 独立 ' + (it.time || '--:--'))
        : (freqTxt(it.days) + ' · 随巡检推送');
      /* 行首勾选框 = 启用/停用（管理面职责）；今日完成去概览卡/托盘勾 */
      return '<div class="dl-row' + (!enabled ? ' is-off' : '') + '" data-sort-id="' + escHtml(it.id) + '">' +
        '<span class="drag-handle" title="拖动排序">⠿</span>' +
        '<input type="checkbox" class="dl-enable" data-id="' + escHtml(it.id) + '"' +
        (enabled ? ' checked' : '') +
        ' title="启用/停用（停用后不提醒不推送，配置保留）">' +
        '<div class="dl-main"><span class="dl-name">' + escHtml(it.name) + '</span>' +
        '<span class="dl-meta">' + escHtml(modeTxt + resetTxt) +
        (done ? ' · 今日已打卡' : '') + (!enabled ? ' · 已停用' : '') + '</span></div>' +
        '<button type="button" class="dl-edit" data-id="' + escHtml(it.id) + '">编辑</button>' +
        '<button type="button" class="dl-del" data-id="' + escHtml(it.id) + '" title="删除，之后不再提醒">×</button>' +
        '</div>';
    }).join('');
  }
  const doneN = items.filter(function(i){ return i.done_today; }).length;
  setSum('dailies', items.length
    ? (items.length + ' 项 · 今日 ' + doneN + '/' + items.length) : '0 项', '自定义提醒');
  if (_dailiesSort) { try { _dailiesSort.destroy(); } catch (e) {} _dailiesSort = null; }
  if (items.length) {
    _dailiesSort = makeSortable(box, {
      items: function(){
        return Array.prototype.slice.call(box.querySelectorAll('[data-sort-id]'))
          .map(function(el){ return { id: el.getAttribute('data-sort-id'), el: el }; });
      },
      mode: 'shift', handle: '.drag-handle',
      onCommit: function(ids){ saveOrder('rl-order-dailies', ids); }
    });
  }
}
var _dailiesSort = null;

/* 自定义提醒卡模板（合并网格用）：与游戏卡同骨架，额外带 data-kind/dual id */
function dailyCardHtml(it){
  const done = !!it.done_today;
  const first = (it.name || '?').trim().charAt(0) || '?';
  const modeTxt = it.mode === 'standalone'
    ? (freqTxt(it.days) + ' · 独立 ' + (it.time || '--:--'))
    : (freqTxt(it.days) + ' · 随巡检推送');
  const tip = '点击勾掉/恢复今日 ｜ 推送效果：' + (it.push_text || '') +
    '\n也可在屏幕右下角的托盘图标右键勾掉';
  return '<div class="card gcard dl-gcard' + (done ? ' is-done' : '') +
      '" style="--gc:var(--brand)" data-id="' + escHtml(it.id) +
      '" data-sort-id="' + escHtml(it.id) + '" data-kind="daily"' +
      '" data-tip="' + escHtml(tip) + '" title="点击勾掉/恢复今日打卡">' +
    '<div class="gcard-head">' +
      '<span class="gcard-ico ph">' + escHtml(first) + '</span>' +
      '<div class="gcard-name"><b>' + escHtml(it.name) + '</b></div>' +
      '<div class="gcard-streak"><b class="value">' + Number(it.streak || 0) +
      '</b><small>连续天数</small></div>' +
    '</div>' +
    '<div class="gcard-daily"><span class="dim">' + escHtml(modeTxt) + '</span>' +
      '<button type="button" class="dl-toggle' + (done ? ' done' : '') +
      '" data-id="' + escHtml(it.id) + '" title="点击勾掉/恢复今日">' +
      (done ? '✓ 已打卡' : '打卡') + '</button>' +
    '</div>' +
    '</div>';
}

/* 自定义提醒数据到手后触发合并网格重绘（原 #manual-group 容器已并入 #h-stats） */
function renderManualGroup(){
  renderOverview();
}

async function toggleDailiesEnable(id, enabled, box){
  if (box) box.disabled = true;
  const it = (dlState.items || []).find(function(i){ return i.id === id; }) || {};
  try {
    const d = await postJSON('/api/custom_dailies', {
      action: 'update', id: id, name: it.name, mode: it.mode,
      time: it.time || '', reset: it.reset || '04:00',
      template: it.template || '', enabled: enabled,
      days: Array.isArray(it.days) ? it.days : undefined,   // 缺省=每天（后端兜底）
    });
    if (!d.ok) toast(d.message || '操作失败', true);
    await loadDailies();   // 停用后托盘/概览/推送同源跟进
  } catch (e) {
    toast('操作失败：' + e, true);
    if (box) box.disabled = false;
  }
}

async function toggleDailiesDone(id, done, box){
  if (box) box.disabled = true;
  try {
    const d = await postJSON('/api/custom_dailies',
                             { action: 'toggle_done', id: id, undo: !done });
    if (!d.ok) toast(d.message || '操作失败', true);
    await loadDailies();   // 回显以服务端为准（三面同账本）
    loadHistory();         // 卡在报表页上方：热力图今日格必须立即跟上
                           //（2026-11-18 用户实证：只刷 30s 轮询等不来——
                           // 指纹里手动项只有计数，格子翻面后仍可能判「无变化」）
  } catch (e) {
    toast('操作失败：' + e, true);
    if (box) box.disabled = false;
  }
}

/* 弹窗：新增/编辑共用（dlEditingId 空=新增） */
let dlEditingId = '';

function currentDailiesMode(){
  const b = document.querySelector('#df-mode button.on');
  return b ? b.dataset.mode : 'merged';
}

/* 多提醒时刻（2026-11-25）：从 .df-time-input 收集合法 HH:MM（去重保序）。
   独立成函数便于测试；空/非法过滤，与后端口径一致。 */
function collectDailiesTimes(){
  const out = [];
  document.querySelectorAll('.df-time-input').forEach(function(inp){
    const v = (inp.value || '').trim();
    if (/^\d{1,2}:\d{2}$/.test(v) && out.indexOf(v) < 0 && out.length < 5) out.push(v);
  });
  return out;
}

/* 生成一行时刻输入（含删除钮）；value 空=新行。至少保留一行。 */
function addDailiesTimeLine(value){
  const wrap = document.getElementById('df-times');
  if (!wrap) return;
  const lines = wrap.querySelectorAll('.df-time-line');
  if (lines.length >= 5) return;
  const row = document.createElement('div');
  row.className = 'df-time-line';
  const inp = document.createElement('input');
  inp.type = 'time'; inp.className = 'df-time-input'; inp.step = '60';
  inp.value = value || '';
  inp.addEventListener('input', updateDailiesPreview);
  const del = document.createElement('button');
  del.type = 'button'; del.className = 'mini df-time-del'; del.textContent = '×';
  del.title = '删除这个时刻';
  row.appendChild(inp); row.appendChild(del);
  wrap.appendChild(row);
}

function updateDailiesPreview(){
  const ta = document.getElementById('df-template');
  const rawName = document.getElementById('df-name').value.trim();
  const name = rawName || '（名称）';
  const tpl = ta.value.trim()
    || dlState.default_template
    || '{status} {name}：今日进度（{progress}）';
  const timeVal = currentDailiesMode() === 'standalone'
    ? (collectDailiesTimes().join('、') || '--:--') : '';
  /* 预览按未完成态示意（推送发生在未完成时）；{status}/{progress} 由后端按实态渲染 */
  const txt = tpl.replace(/\{name\}/g, name).replace(/\{time\}/g, timeVal)
    .replace(/\{status\}/g, '[未完成]').replace(/\{progress\}/g, '0/1')
    .replace(/\{[a-zA-Z_]+\}/g, '');
  /* 用户视角（2026-11-13）：不裸露模板变量——没填名称=引导话，填了名称=
     模板框占位直显最终消息形态；此时占位本身就是预览，下方推送效果行
     去冗余只在自定义模板（框内是变量文本）时出现 */
  const preview = document.getElementById('df-preview');
  if (!rawName) {
    if (!ta.value.trim()) ta.placeholder = '填写名称后显示推送效果';
    preview.hidden = true;
    return;
  }
  if (!ta.value.trim()) {
    ta.placeholder = '[默认] ' + txt;
    preview.hidden = true;
  } else {
    preview.hidden = false;
    preview.textContent = '推送效果：' + txt;
  }
}

function setDailiesMode(mode){
  document.querySelectorAll('#df-mode button').forEach(function(b){
    b.classList.toggle('on', b.dataset.mode === mode);
  });
  const row = document.getElementById('df-time-row');
  if (row) row.classList.toggle('is-disabled', mode !== 'standalone');
  document.querySelectorAll('.df-time-input').forEach(function(i){ i.disabled = mode !== 'standalone'; });
  const add = document.getElementById('df-time-add');
  if (add) add.disabled = mode !== 'standalone';
  updateDailiesPreview();
}

function openDailiesModal(id){
  dlEditingId = id || '';
  const it = (dlState.items || []).find(function(i){ return i.id === id; }) || {};
  document.getElementById('dailies-modal-title').textContent =
    id ? '编辑提醒' : '新增提醒';
  document.getElementById('df-name').value = it.name || '';
  setDailiesMode(it.mode || 'merged');
  // 多时刻：先清掉旧行（保留第一行），再按 times[] 重建
  const timesWrap = document.getElementById('df-times');
  if (timesWrap) {
    const lines = timesWrap.querySelectorAll('.df-time-line');
    for (let k = lines.length - 1; k >= 1; k--) lines[k].remove();
    const first = timesWrap.querySelector('.df-time-input');
    const list = (it.times && it.times.length) ? it.times : [it.time || '20:00'];
    if (first) first.value = list[0] || '20:00';
    for (let k = 1; k < list.length; k++) addDailiesTimeLine(list[k]);
  }
  document.getElementById('df-reset').value = it.reset || '04:00';
  setDays(it.days);
  document.getElementById('df-enabled').checked = it.enabled !== false;
  document.getElementById('df-template').value = it.template || '';
  document.getElementById('df-err').hidden = true;
  updateDailiesPreview();
  document.getElementById('dailies-modal').hidden = false;
}

function closeDailiesModal(){
  document.getElementById('dailies-modal').hidden = true;
}

document.getElementById('btn-dailies-add')
  .addEventListener('click', function(){ openDailiesModal(''); });
document.getElementById('dailies-list').addEventListener('change', function(e){
  const box = e.target.closest('.dl-enable');
  if (box) toggleDailiesEnable(box.dataset.id, box.checked, box);
});
document.getElementById('dailies-list').addEventListener('click', function(e){
  const ed = e.target.closest('.dl-edit');
  if (ed) { openDailiesModal(ed.dataset.id); return; }
  const del = e.target.closest('.dl-del');
  if (del) postDailiesDelete(del.dataset.id);
});
/* 自定义卡打卡按钮：合并后卡片在 #h-stats，用 document 级委托（整卡隐藏点击已删） */
document.addEventListener('click', function(e){
  const btn = e.target.closest('.dl-toggle');
  if (btn) toggleDailiesDone(btn.dataset.id, !btn.classList.contains('done'), null);
});
const accDlEl = document.getElementById('acc-dailies');
if (accDlEl) {
  accDlEl.addEventListener('toggle', function(){
    if (accDlEl.open) loadDailies();   // 每次展开强制重拉：页面里的清单永不过期
  });
}
document.getElementById('df-mode').addEventListener('click', function(e){
  const b = e.target.closest('button[data-mode]');
  if (b) setDailiesMode(b.dataset.mode);
});
const dfTimeAdd = document.getElementById('df-time-add');
if (dfTimeAdd) dfTimeAdd.addEventListener('click', function(){ addDailiesTimeLine(''); });
// 事件委托（动态行免疫重绘/重复绑定）：删时刻 + 输入预览，统一处理所有行含第一行
const dfTimesWrap = document.getElementById('df-times');
if (dfTimesWrap) {
  dfTimesWrap.addEventListener('click', function(e){
    const del = e.target.closest('.df-time-del');
    if (!del) return;
    const line = del.closest('.df-time-line');
    const lines = dfTimesWrap.querySelectorAll('.df-time-line');
    if (lines.length <= 1) {
      const inp = line.querySelector('.df-time-input');
      if (inp) { inp.value = ''; updateDailiesPreview(); }
    } else { line.remove(); updateDailiesPreview(); }
  });
  dfTimesWrap.addEventListener('input', function(e){
    if (e.target.closest('.df-time-input')) updateDailiesPreview();
  });
}
document.getElementById('df-days').addEventListener('click', function(e){
  const chip = e.target.closest('.wd-chip');
  if (chip) chip.classList.toggle('on');   // 多选，全不选在保存时拦截
});
['df-name', 'df-time', 'df-template'].forEach(function(id){
  document.getElementById(id).addEventListener('input', updateDailiesPreview);
});
document.getElementById('df-tpl-reset').addEventListener('click', function(){
  document.getElementById('df-template').value = '';
  updateDailiesPreview();
});
document.getElementById('dailies-modal-close').addEventListener('click', closeDailiesModal);
document.getElementById('df-cancel').addEventListener('click', closeDailiesModal);
document.getElementById('dailies-modal').addEventListener('click', function(e){
  if (e.target === this) closeDailiesModal();   // 点遮罩关闭
});
document.addEventListener('keydown', function(e){
  if (e.key === 'Escape' && !document.getElementById('dailies-modal').hidden) {
    closeDailiesModal();
  }
});

function postDailiesDelete(id){
  postJSON('/api/custom_dailies', { action: 'del', id: id })
    .then(function(d){
      if (!d.ok) { toast(d.message || '删除失败', true); return; }
      toast(d.message || '已删除');
      loadDailies();
    })
    .catch(function(e){ toast('删除失败：' + e, true); });
}

document.getElementById('df-save').addEventListener('click', function(){
  const btn = this;
  const name = document.getElementById('df-name').value.trim();
  const mode = currentDailiesMode();
  const times = mode === 'standalone' ? collectDailiesTimes() : [];
  const err = document.getElementById('df-err');
  if (!name) { err.textContent = '名称不能为空'; err.hidden = false; return; }
  if (mode === 'standalone' && !times.length) {
    err.textContent = '独立时刻至少需要选择一个时间'; err.hidden = false; return;
  }
  const days = collectDays();
  if (!days.some(Boolean)) {
    err.textContent = '至少勾选一个重复日'; err.hidden = false; return;
  }
  err.hidden = true;
  btn.disabled = true;
  const payload = {
    action: dlEditingId ? 'update' : 'add',
    name: name, mode: mode,
    time: mode === 'standalone' ? (times[0] || '') : '',
    times: times,
    reset: document.getElementById('df-reset').value || '04:00',
    template: document.getElementById('df-template').value.trim(),
    enabled: document.getElementById('df-enabled').checked,
    days: days,
  };
  if (dlEditingId) payload.id = dlEditingId;
  postJSON('/api/custom_dailies', payload)
    .then(function(d){
      btn.disabled = false;
      if (!d.ok) { err.textContent = d.message || '保存失败'; err.hidden = false; return; }
      closeDailiesModal();
      toast(d.message || '已保存');
      loadDailies();
    })
    .catch(function(e){
      btn.disabled = false;
      toast('保存失败：' + e, true);
    });
});

loadDailies().catch(function(){});   // 初始拉一次（报表组同源）

/* dl-refresh-bind-begin */
/* 托盘打卡走 C# 壳 POST toggle_done，只刷托盘菜单——已打开的概览页若一直
   停留就看不到刚打的卡。切回窗口 / 从后台变可见时重拉（方案A，零后端改动，
   不给接口添轮询请求）：数据同账本（custom_dailies_state.json），只补刷新触发。 */
window.addEventListener('focus', function(){ loadDailies().catch(function(){}); });
document.addEventListener('visibilitychange', function(){
  if (!document.hidden) loadDailies().catch(function(){});
});
/* dl-refresh-bind-end */

/* ========================= 折叠面板参数摘要 =========================
   每个设置行标题右侧的 11px 摘要，数据永远取当前 DOM（开关 + 输入框）。
   三类时机会刷新：
   ① 用户改动：下方 input/change 监听（一次性绑定，dataset 闸门防叠加）
   ② 后端数据渲染完：renderAutostart / renderThresholds / renderCatchUp /
      renderActivitySwitch 末尾各调一次
   ③ 页面初始化：模块末尾立即调一次，未拿到后端数据时诚实显示「读取中…」 */
function setSum(id, text, full){
  const el = document.getElementById('sum-' + id);
  if (!el) return;
  el.textContent = text;
  el.title = full || text;   // 紧凑文案/截断时，悬停看全量
}

function refreshSetSummaries(){
  /* 2026-11-01 裁决：折叠态值列统一只显示开关状态词（已开启/未开启），
     五行同宽保持整齐；参数摘要退到 title 悬浮，具体数值在抽屉输入框里 */
  const cuBox = document.getElementById('catch-up-toggle');
  const cuMin = document.getElementById('catch-up-minutes');
  const cuLoaded = cuMin && String(cuMin.value).trim() !== '';
  if (!cuLoaded) setSum('catchup', '读取中…');
  else if (cuBox && !cuBox.checked) setSum('catchup', '未开启');
  else {
    const v = parseInt(cuMin.value, 10);
    setSum('catchup', '已开启',
      !isNaN(v) && v > 0 ? '补发窗口 ' + v + ' 分钟' : '不补发');
  }

  const rsBox = document.getElementById('resin-toggle');
  const rsInputs = ['genshin', 'starrail', 'zzz', 'arknights', 'endfield', 'wuwa', 'pgr', 'bh3']
    .map(function(g){ return document.getElementById('resin-' + g); });
  const rsLoaded = rsInputs.some(function(inp){ return inp && String(inp.value).trim() !== ''; });
  if (!rsLoaded) setSum('resin', '读取中…');
  else if (rsBox && !rsBox.checked) setSum('resin', '未开启');
  else {
    const labeled = [];
    [['genshin','原神'],['starrail','星铁'],['zzz','绝区零'],
     ['arknights','方舟'],['endfield','终末地'],['wuwa','鸣潮'],['pgr','战双'],['bh3','崩3']].forEach(function(r){
      const inp = document.getElementById('resin-' + r[0]);
      const v = inp ? parseInt(inp.value, 10) : NaN;
      labeled.push(r[1] + ' ' + (isNaN(v) ? '–' : (v === 0 ? '关' : v)));
    });
    setSum('resin', '已开启', labeled.join(' · '));
  }

  const acBox = document.getElementById('activity-toggle');
  const acDays = document.getElementById('activity-days');
  const acLoaded = acDays && String(acDays.value).trim() !== '';
  if (!acLoaded) setSum('activity', '读取中…');
  else if (acBox && !acBox.checked) setSum('activity', '未开启');
  else {
    const v = parseInt(acDays.value, 10);
    setSum('activity', '已开启',
      !isNaN(v) && v > 0 ? '提前 ' + v + ' 天' : '未设置天数');
  }
}

/* 摘要跟随所有改动：7 个数字输入（input+change）。
   4 个开关的 change 已由既有启停处理函数持有（toggleAutostart 等），
   按死命令「同一事件只绑一次」，摘要刷新并入了那些函数的开头，这里不再绑。
   页面 DOM 是静态的、Tab 切换只切 display 不重建，这里只会执行一次；
   dataset 闸门再兜底，重复调用不会叠加监听器 */
(function bindSetSummaries(){
  ['catch-up-minutes', 'activity-days', 'resin-genshin', 'resin-starrail',
   'resin-zzz', 'resin-arknights', 'resin-endfield', 'resin-wuwa', 'resin-pgr', 'resin-bh3'].forEach(function(id){
    const el = document.getElementById(id);
    if (!el || el.dataset.sumBound) return;
    el.dataset.sumBound = '1';
    el.addEventListener('input', refreshSetSummaries);
    el.addEventListener('change', refreshSetSummaries);
  });
  /* 首屏：立即按当前 DOM 画一版（此刻多半是「读取中…」，
     后端数据到手后由 render*() 末尾的刷新接管） */
  refreshSetSummaries();
})();
document.getElementById('btn-live-refresh')
  .addEventListener('click', function(){ loadLive(true); });
document.getElementById('btn-act-refresh')
  .addEventListener('click', refreshActivities);
/* 活动卡片是动态渲染的，删除按钮与抽屉把手用事件委托挂在容器上 */
document.getElementById('act-list').addEventListener('click', function(e){
  if (!e.target.closest) return;
  const handle = e.target.closest('.act-drawer-handle');
  if (handle) {                                   // 「已完成」抽屉：点击展开 / 再点收起
    const drawer = handle.closest('.act-drawer');
    if (drawer) drawer.classList.toggle('open');
    return;
  }
  const cdToggle = e.target.closest('.act-cd-toggle');
  if (cdToggle) {                                  // #12：点剩余/距开启时间展开始末时间
    const card = cdToggle.closest('.acard');
    if (card) card.classList.toggle('time-open');
    return;
  }
  const btn = e.target.closest('.act-del');
  if (btn) { e.preventDefault(); deleteActivity(btn); }
});

/* 折叠面板标题栏里的开关 / 小按钮：只做自己的事，不连带展开或收起面板。 */
document.querySelectorAll('.set-head .toggle, .set-head .mini, .set-head .btn')
  .forEach(function(el){
    el.addEventListener('click', function(e){ e.stopPropagation(); });
  });

async function saveTimes(times){
  try {
    const d = await postJSON('/api/schedule', { times: times });
    if (!d.ok) { toast(d.message || '保存失败', true); return false; }
    renderSchedule(d, true);      // 保存结果是权威数据，无视拖动避让
    toast(d.message || '已保存');
    return true;
  } catch (e) {
    toast('保存失败：' + e, true);
    return false;
  }
}

async function saveWeekly(){
  const enabled = !!(document.getElementById('weekly-toggle') || {}).checked;
  const times = [...document.querySelectorAll('#weekly-times .chip-time')]
    .map(function(el){ return el.textContent.trim(); })
    .filter(function(t){ return /^\d{1,2}:\d{2}$/.test(t); });
  try {
    const d = await postJSON('/api/schedule', {
      weekly_reminder_enabled: enabled, weekly_reminder_times: times
    });
    if (!d.ok) { toast(d.message || '保存失败', true); return false; }
    renderSchedule(d, true);
    toast(d.message || '已保存');
    return true;
  } catch (e) {
    toast('保存失败：' + e, true);
    return false;
  }
}

async function addTime(){
  const input = document.getElementById('d-new-time');
  const value = (input.value || '').trim();
  if (!value) { toast('请先选择时间', true); return; }
  const current = currentTimes();
  if (current.indexOf(value) >= 0) { toast('这个时间点已经有了', true); return; }
  await saveTimes(current.concat([value]));
}

function currentTimes(){
  return [...document.querySelectorAll('#d-times .chip-time')]
    .map(function(el){ return el.textContent.trim(); })
    .filter(function(t){ return /^\d{1,2}:\d{2}$/.test(t); });
}

document.getElementById('d-times').addEventListener('click', async function(e){
  const edit = e.target.closest('[data-edit]');
  if (edit) { rlOpenAddTime(edit.dataset.edit, edit.dataset.edit); return; }
  const btn = e.target.closest('[data-remove]');
  if (!btn) return;
  const target = btn.dataset.remove;
  const current = currentTimes();
  if (current.length <= 1) { toast('至少要保留一个时间点', true); return; }
  await saveTimes(current.filter(function(t){ return t !== target; }));
});

document.getElementById('btn-add-time').addEventListener('click', addTime);
/* 周常统一提醒（#2 2026-11-27）：开关/添加/删除都走 saveWeekly 一条链路 */
(function(){
  const toggle = document.getElementById('weekly-toggle');
  const addBtn = document.getElementById('weekly-time-add');
  const box = document.getElementById('weekly-times');
  if (toggle) toggle.addEventListener('change', saveWeekly);
  if (addBtn) addBtn.addEventListener('click', async function(){
    const input = document.getElementById('weekly-new-time');
    const value = (input.value || '').trim();
    if (!value) { toast('请先选择时间', true); return; }
    const cur = [...document.querySelectorAll('#weekly-times .chip-time')]
      .map(function(el){ return el.textContent.trim(); });
    if (cur.length >= 5) { toast('最多 5 个提醒时刻', true); return; }
    if (cur.indexOf(value) >= 0) { toast('这个时间点已经有了', true); return; }
    const enabled = !!toggle?.checked;
    const d = await postJSON('/api/schedule', {
      weekly_reminder_enabled: enabled, weekly_reminder_times: cur.concat([value])
    });
    if (d.ok) { renderSchedule(d, true); toast(d.message || '已添加'); }
    else toast(d.message || '保存失败', true);
  });
  if (box) box.addEventListener('click', async function(e){
    const del = e.target.closest('[data-weekly-remove]');
    if (!del) return;
    const cur = [...document.querySelectorAll('#weekly-times .chip-time')]
      .map(function(el){ return el.textContent.trim(); });
    const d = await postJSON('/api/schedule', {
      weekly_reminder_enabled: !!(toggle && toggle.checked),
      weekly_reminder_times: cur.filter(function(t){ return t !== del.dataset.weeklyRemove; })
    });
    if (d.ok) { renderSchedule(d, true); toast(d.message || '已删除'); }
    else toast(d.message || '保存失败', true);
  });
})();
/* 时间轴点击落点：点击位置换算成分钟（0–1439，四舍五入到整分），
   写入时间输入框后调 addTime() —— 与「添加」按钮共用同一条去重 + 保存链路，
   点在已有圆点上会得到「这个时间点已经有了」提示，不会误删。 */
/* 拖完圆点后浏览器会补一次 click（不当成新增）。这里用「截止时间戳」而不是
   dataset 持久标志：标志一旦留下而那次 click 没来（拖到标尺外松手等），
   会永久吞掉之后所有点击，表现为「点时间轴没反应」——时间戳会自行过期。 */
var rlSuppressClickUntil = 0;
(function bindRulerClick(){
  const ruler = document.getElementById('d-ruler');
  if (!ruler || ruler.dataset.rulerBound) return;
  ruler.dataset.rulerBound = '1';
  ruler.addEventListener('click', function(e){
    if (Date.now() < rlSuppressClickUntil) { rlSuppressClickUntil = 0; return; }
    const dot = e.target.closest('.ruler-dot');
    if (dot) { rlSelect(dot.dataset.t); return; }   // 点圆点 = 选中（交给 ▲▼ / 拖动）
    const rect = ruler.getBoundingClientRect();
    if (!rect.width) return;
    selTime = null; moveFrom = null; rlPaintSel();   // 空白处点击 = 新增，立即清掉选中态
    const mins = Math.round((e.clientX - rect.left) / rect.width * 1440);
    const clamped = Math.min(1439, Math.max(0, mins));
    rlOpenAddTime(rlMins2Str(clamped));   // 先弹确认框（框内可微调），确定后才真正添加
  });
})();

/* ---- 选中 / 拖动改点 / ▲▼ 微调（保存仍走 saveTimes 同一条链路） ---- */
let selTime = null;      // 当前选中的时间点（HH:MM），null = 未选中
let moveFrom = null;     // 本次编辑前该点在列表里的原值（保存成功后跟进）
let rlEditFrom = null;   // 编辑已有时间点时的来源值；null = 纯新增
function rlMins2Str(m){
  const v = ((Math.round(m) % 1440) + 1440) % 1440;   // 跨 0 点回绕
  return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0');
}
function rlStr2Mins(s){
  const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/);
  return m ? (+m[1] * 60 + +m[2]) : null;
}
function rlPaintSel(){
  document.querySelectorAll('#d-ruler .ruler-dot').forEach(function(el){
    el.classList.toggle('sel', el.dataset.t === selTime);
  });
}
function rlSelect(t){
  selTime = (selTime === t) ? null : t;
  if (selTime == null) { moveFrom = null; rlPaintSel(); return; }
  moveFrom = t;
  const input = document.getElementById('d-new-time');
  if (input) input.value = t;
  rlPaintSel();
  toast('已选中 ' + t + '：点箭头微调 1 分钟，或左右拖动圆点');
}

/* 拖动圆点改时间。24 小时铺在 ~600px 上，1px≈2.4 分钟，不做吸附就会每个像素乱跳，
   这是「手感差」的根因。做法对齐几个成熟实现：
     · noUiSlider 的 step 吸附：值吸附到 5 分钟网格；按住 Shift 切 1 分钟精调
     · vis-timeline 的 tooltipOnItemUpdateTime：拖动中跟出大号时间气泡 + 竖向指示线
     · Premiere / Flick 的修饰键切精度与 Esc 取消
   位置本身连续跟手（拖动中不做取整），只有「值」吸附，眼睛看到的是稳定数字；
   拖到别的已有点上气泡变红标「已有」，松手不落库。 */
(function bindRulerDrag(){
  const ruler = document.getElementById('d-ruler');
  if (!ruler || ruler.dataset.dragBound) return;
  ruler.dataset.dragBound = '1';

  const STEP = 5;        // 默认吸附 5 分钟
  const STEP_FINE = 1;   // Shift 精调
  const DEAD = 3;        // 起拖阈值
  let drag = null;

  function pctOfMins(m){ return (m / 1440 * 100).toFixed(3) + '%'; }
  /* 网格吸附；但吸附不许「反向」——已有的 06:46 / 23:59 往右拖时，
     不能被就近网格拽回到 06:45 / 23:55 */
  function snapMins(m, fine, fromM){
    const step = fine ? STEP_FINE : STEP;
    const max = 1440 - step;                       // 5 分钟档最高 23:55
    const v = Math.min(max, Math.max(0, Math.round(m / step) * step));
    if (fromM != null && (v - fromM) * (m - fromM) < 0) return fromM;
    return v;
  }
  function ghostBox(){
    let g = ruler.querySelector('.ruler-ghost');
    if (!g) {
      g = document.createElement('div');
      g.className = 'ruler-ghost';
      g.innerHTML = '<b><span class="t"></span><em></em></b>';
      ruler.appendChild(g);
    }
    return g;
  }
  /* 气泡贴着标尺边缘时往内推，避免溢出卡片；竖向指示线始终指向真实位置 */
  function placeGhost(g, pct, raw){
    g.style.setProperty('--gx', pct);
    const b = g.querySelector('b');
    const bw = b.offsetWidth || 0;
    if (!bw) return;
    const cx = raw / 1440 * drag.width;
    let over = 0;
    if (cx - bw / 2 < 0) over = bw / 2 - cx;
    else if (cx + bw / 2 > drag.width) over = drag.width - cx - bw / 2;
    b.style.transform = 'translateX(calc(-50% + ' + over.toFixed(1) + 'px))';
  }
  function dropGhost(){
    const g = ruler.querySelector('.ruler-ghost');
    if (g) g.remove();
  }
  /* 收尾：清类名、去气泡。圆点位置不在这里回退——成功落库要停在松手处，
     碰撞/取消两条路径都由随后的 renderRuler(currentTimes()) 归位 */
  function settle(){
    const d = drag; drag = null;
    rlDragBeginAt = 0;                          // 解除重排避让，给保存往返留 1.5 秒缓冲
    rlDropGraceUntil = Date.now() + 1500;
    ruler.classList.remove('ruler--dragging');
    document.body.classList.remove('rl-dragging');
    dropGhost();
    if (d) { d.dot.classList.remove('dragging'); d.dot.classList.remove('bad'); }
    return d;
  }

  ruler.addEventListener('pointerdown', function(e){
    if (e.button !== 0) return;
    const dot = e.target.closest('.ruler-dot');
    if (!dot) return;
    const r = ruler.getBoundingClientRect();
    if (!r.width) return;
    const dr = dot.getBoundingClientRect();
    const others = currentTimes().filter(function(t){ return t !== dot.dataset.t; });
    drag = {
      dot: dot,
      from: dot.dataset.t,
      fromMins: rlStr2Mins(dot.dataset.t),
      x0: e.clientX,
      grabDX: e.clientX - (dr.left + dr.width / 2),   // 抓在圆点边缘也不跳
      left: r.left,
      width: r.width,                                  // 起拖时量一次，后续不再反复读布局
      othersMins: others.map(rlStr2Mins).filter(function(n){ return n != null; }),
      moved: false,
      bad: false,
      lastM: null
    };
    rlDragBeginAt = Date.now();          // 按住即开始避让重排，避免轮询在拖动中把圆点摘掉
    try { ruler.setPointerCapture(e.pointerId); } catch (err) {}
  });

  ruler.addEventListener('pointermove', function(e){
    if (!drag) return;
    if (!drag.moved) {
      if (Math.abs(e.clientX - drag.x0) < DEAD) return;
      drag.moved = true;
      drag.dot.classList.add('dragging');
      ruler.classList.add('ruler--dragging');
      document.body.classList.add('rl-dragging');
    }
    const raw = Math.min(1440, Math.max(0,
      (e.clientX - drag.grabDX - drag.left) / drag.width * 1440));
    const fine = !!e.shiftKey;
    let m = snapMins(raw, fine, drag.fromMins);
    /* 落在别的点旁边（相差不足 5 分钟）算撞车：吸附到那个点的原值并标红，
       这样气泡显示的就是「已有的那个时间」，不会出现 23:55 盖在 23:59 上还以为没事 */
    let bad = false;
    for (let i = 0; i < drag.othersMins.length; i++) {
      if (Math.abs(drag.othersMins[i] - m) < 5) { m = drag.othersMins[i]; bad = true; break; }
    }
    const pct = pctOfMins(raw);          // 位置连续，值才吸附
    drag.dot.style.left = pct;
    const g = ghostBox();
    placeGhost(g, pct, raw);
    if (m !== drag.lastM || bad !== drag.bad) {   // 值没变就不动 DOM，避免无谓重排
      drag.lastM = m; drag.bad = bad;
      const t = rlMins2Str(m);
      g.querySelector('.t').textContent = t;
      g.querySelector('em').textContent = bad ? '已有' : (fine ? '精调 1 分钟' : 'Shift 精调');
      g.classList.toggle('bad', bad);
      drag.dot.classList.toggle('bad', bad);
      drag.dot.dataset.t = t;
      drag.dot.setAttribute('title', t);
      const lab = drag.dot.querySelector('span');
      if (lab) lab.textContent = t;
      const input = document.getElementById('d-new-time');
      if (input) input.value = t;
    }
  });

  ruler.addEventListener('pointerup', function(e){
    if (!drag) return;
    const d = drag;
    try { ruler.releasePointerCapture(e.pointerId); } catch (err) {}
    if (!d.moved) { settle(); return; }        // 没动 → 交给 click 走选中
    const now = d.dot.dataset.t;
    const bad = d.bad;
    settle();
    rlSuppressClickUntil = Date.now() + 600;   // 拖完紧跟的 click 不当成新增
    if (bad) {
      toast('这个时间点已经有了', true);
      renderRuler(currentTimes());
      return;
    }
    if (now === d.from) return;
    selTime = now; moveFrom = d.from; rlPaintSel();
    rlSaveMove(d.from, now);                   // 松手立即落库，不等 450ms 防抖
  });

  ruler.addEventListener('pointercancel', function(){
    if (!drag) return;
    settle();
    renderRuler(currentTimes()); rlPaintSel();
  });

  /* 拖到一半不想改了：Esc 撤回原位，不落库 */
  window.addEventListener('keydown', function(e){
    if (!drag || !drag.moved || e.key !== 'Escape') return;
    settle();
    renderRuler(currentTimes()); rlPaintSel();
    toast('已取消');
  });
})();

/* ========================================================================
 * 卡片拖拽排序（2026-11-26，优化清单 #6/#8）
 * 顺序存 localStorage（rl-order-*），不碰后端数据契约。
 * 复用上面标尺圆点的 pointer 范式：阈值防误触、setPointerCapture、
 * Esc/pointercancel 回滚、松手才提交最终顺序。
 * 位置抽象成一维 id 数组；网格用 swap、单列列表用 shift。
 * ======================================================================== */

/* 读顺序：过滤已不存在的 id（账号解绑），新出现的 id 按 validIds 默认序补齐 */
function loadOrder(key, validIds){
  let raw;
  try { raw = JSON.parse(localStorage.getItem(key) || '[]'); }
  catch (e) { raw = []; }
  if (!Array.isArray(raw)) raw = [];
  const valid = new Set(validIds);
  const seen = new Set();
  const out = [];
  raw.forEach(function(id){
    if (valid.has(id) && !seen.has(id)) { out.push(id); seen.add(id); }
  });
  validIds.forEach(function(id){ if (!seen.has(id)) out.push(id); });
  return out;
}

function saveOrder(key, idArray){
  try { localStorage.setItem(key, JSON.stringify(idArray)); } catch (e) {}
}

/* 合并网格的统一顺序（纯函数，不写 localStorage——首渲染两批数据可能只到一批，
   若此时固化半批顺序会导致「谁先到谁在前」的不稳定默认序）。顺序只在用户拖动时由 onCommit 落盘。 */
function getOverviewOrder(gameIds, dailyIds){
  gameIds = gameIds || []; dailyIds = dailyIds || [];
  const valid = gameIds.concat(dailyIds);   // 默认序：游戏在前、自定义在后（稳定）
  let raw;
  try { raw = JSON.parse(localStorage.getItem('rl-order-overview') || 'null'); }
  catch (e) { raw = null; }
  if (!Array.isArray(raw)) {
    // 未拖过：老 rl-order-gcards 顺序（若有）优先，其余按默认序
    let old;
    try { old = JSON.parse(localStorage.getItem('rl-order-gcards') || '[]'); }
    catch (e) { old = []; }
    if (!Array.isArray(old)) old = [];
    raw = old.filter(function(id){ return gameIds.indexOf(id) >= 0; }).concat(valid);
  }
  const validSet = new Set(valid), seen = new Set(), out = [];
  raw.forEach(function(id){ if (validSet.has(id) && !seen.has(id)) { out.push(id); seen.add(id); } });
  valid.forEach(function(id){ if (!seen.has(id)) out.push(id); });
  return out;
}

function reorderSwap(ids, from, to){
  const out = ids.slice();
  if (from === to || from < 0 || to < 0 || from >= out.length || to >= out.length) return out;
  const t = out[from]; out[from] = out[to]; out[to] = t;
  return out;
}

function reorderShift(ids, from, to){
  const out = ids.slice();
  if (from === to || from < 0 || to < 0 || from >= out.length || to >= out.length) return out;
  const m = out.splice(from, 1)[0];
  out.splice(to, 0, m);
  return out;
}

/* 把 container 的直接子项变成可拖拽。
   opts = { items: ()=>[{id,el}], key, mode:'swap'|'shift', onCommit:(ids,key)=>void }
   拖动中 makeSortable 自己用 appendChild 移动 DOM 节点（不销毁、pointer capture 不丢），
   松手时按 DOM 当前顺序读 id 数组提交；Esc/pointercancel 回滚到起始顺序、不提交。
   容器子项需带 data-sort-id 属性（与 items() 的 id 对应）。 */
function makeSortable(container, opts){
  if (!container) return { destroy: function(){} };
  const THRESH = 6;   // px，防点击误判成拖动
  let st = null;
  function idEls(){   // id -> el 映射（每次现取，节点对象稳定）
    const m = {};
    (opts.items() || []).forEach(function(it){ if (it && it.el) m[it.id] = it.el; });
    return m;
  }
  function idsFromDom(){
    return Array.prototype.slice.call(container.querySelectorAll('[data-sort-id]'))
      .map(function(el){ return el.getAttribute('data-sort-id'); });
  }
  function place(ids, map){
    // appendChild 把已有节点移到末尾，按目标顺序依次 append 即完成重排；不销毁节点
    ids.forEach(function(id){ if (map[id]) container.appendChild(map[id]); });
  }
  function cleanup(){
    if (!st) return;
    try { container.releasePointerCapture(st.pointerId); } catch (e) {}
    (st.ids || []).forEach(function(id){ if (st.map[id]) st.map[id].classList.remove('is-dragging'); });
    st = null;
    document.body.classList.remove('rl-dragging');
  }
  var _onDown = function(e){
    if (e.button !== 0) return;
    // 交互元素（按钮/勾选框/链接）不发起拖拽：setPointerCapture 会把 click 的 target
    // 重定向到容器，吞掉卡内按钮（如自定义卡打卡 .dl-toggle）的点击
    if (e.target.closest('button, input, a, select, textarea')) return;
    // 有 handle 时只认手柄起点（行内有按钮/勾选框，防误触）；无 handle 则整卡可拖
    if (opts.handle && !e.target.closest(opts.handle)) return;
    const el = e.target.closest('[data-sort-id]');
    if (!el || !container.contains(el)) return;
    const map = idEls();
    const id = el.getAttribute('data-sort-id');
    if (!map[id]) return;
    st = { pointerId: e.pointerId, id: id, x0: e.clientX, y0: e.clientY,
           moved: false, map: map, ids: idsFromDom(), start: idsFromDom() };
    try { container.setPointerCapture(e.pointerId); } catch (err) {}
  };
  var _onMove = function(e){
    if (!st) return;
    if (!st.moved) {
      if (Math.abs(e.clientX - st.x0) < THRESH && Math.abs(e.clientY - st.y0) < THRESH) return;
      st.moved = true;
      document.body.classList.add('rl-dragging');
      if (st.map[st.id]) st.map[st.id].classList.add('is-dragging');
    }
    const ids = idsFromDom();
    let from = ids.indexOf(st.id);
    if (from < 0) return;
    let to = from;
    const all = Array.prototype.slice.call(container.querySelectorAll('[data-sort-id]'));
    for (let i = 0; i < all.length; i++) {
      const r = all[i].getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
        to = i; break;
      }
    }
    if (to !== from) {
      const next = (opts.mode === 'shift') ? reorderShift(ids, from, to) : reorderSwap(ids, from, to);
      place(next, st.map);   // 原地重排，节点不销毁
      st.ids = next;
    }
  };
  var _finish = function(commit){
    if (!st) return;
    const moved = st.moved, finalIds = st.ids.slice(), startIds = st.start.slice();
    cleanup();
    if (!moved || !commit) {
      if (!commit) place(startIds, idEls());   // Esc/cancel：回滚到拖动前顺序
      return;
    }
    if (finalIds.join('\u0000') !== startIds.join('\u0000') && opts.onCommit) {
      opts.onCommit(finalIds, opts.key, startIds);
    }
  };
  var _onUp = function(){ _finish(true); };
  var _onCancel = function(){ _finish(false); };
  var _onKey = function(e){
    if (st && st.moved && e.key === 'Escape') { e.preventDefault(); _finish(false); }
  };
  container.addEventListener('pointerdown', _onDown);
  container.addEventListener('pointermove', _onMove);
  container.addEventListener('pointerup', _onUp);
  container.addEventListener('pointercancel', _onCancel);
  window.addEventListener('keydown', _onKey);
  const api = { destroy: function(){
    container.removeEventListener('pointerdown', _onDown);
    container.removeEventListener('pointermove', _onMove);
    container.removeEventListener('pointerup', _onUp);
    container.removeEventListener('pointercancel', _onCancel);
    window.removeEventListener('keydown', _onKey);
    cleanup();
  }};
  return api;
}

/* 按 localStorage 顺序重排游戏数组（无效/新增 id 由 loadOrder 兜底）。
   三处日常卡渲染点共用，保证拖动后的顺序在重绘/刷新后保持。 */
function orderGames(games, key){
  const list = games || [];
  const byId = {};
  list.forEach(function(g){ byId[g.game || g.id] = g; });
  return loadOrder(key, list.map(function(g){ return g.game || g.id; }))
    .map(function(id){ return byId[id]; }).filter(Boolean);
}

/* 合并网格统一渲染：游戏卡 + 自定义卡混排，null-safe（两数据源独立异步）。
   顺序由 rl-order-overview 决定，游戏id与cd-自定义id天然不冲突。 */
function renderOverview(){
  const box = document.getElementById('h-stats');
  if (!box) return;
  const games = (lastHistory && lastHistory.games) || [];
  const dailies = (dlState.items || []).filter(function(it){ return it.planned_today !== false; });
  const byId = {};
  games.forEach(function(g){ byId[g.game || g.id] = { kind: 'game', data: g }; });
  dailies.forEach(function(it){ byId[it.id] = { kind: 'daily', data: it }; });
  const cards = [];
  getOverviewOrder(games.map(function(g){ return g.game || g.id; }),
                   dailies.map(function(it){ return it.id; })).forEach(function(id){
    const entry = byId[id];
    if (!entry) return;
    cards.push(entry.kind === 'game' ? gameCardHtml(entry.data) : dailyCardHtml(entry.data));
  });
  box.innerHTML = '<div class="gcards">' + cards.join('') + '</div>';
  bindGcardsSort();
}

var _gcardsSort = null;
/* 每次 .gcards 重建后重绑：先销毁旧实例，再绑新容器容器节点。
   onCommit 只落 localStorage（R1：同步弹窗在 Task4 才引入）。 */
function bindGcardsSort(){
  const grid = document.querySelector('#h-stats .gcards');
  if (!grid) return;
  if (_gcardsSort) { try { _gcardsSort.destroy(); } catch (e) {} _gcardsSort = null; }
  _gcardsSort = makeSortable(grid, {
    items: function(){
      return Array.prototype.slice.call(grid.querySelectorAll('[data-sort-id]'))
        .map(function(el){ return { id: el.getAttribute('data-sort-id'), el: el }; });
    },
    mode: 'swap',
    onCommit: function(ids, key, fromIds){ askSyncOrder(ids, fromIds); }
  });
}

/* 实时体力卡排序：单向，只写 rl-order-live，不影响日常 */
var _liveSort = null;
function bindLiveSort(){
  const grid = document.getElementById('live-grid');
  if (!grid || !grid.querySelector('[data-sort-id]')) {
    if (_liveSort) { try { _liveSort.destroy(); } catch (e) {} _liveSort = null; }
    return;
  }
  if (_liveSort) { try { _liveSort.destroy(); } catch (e) {} _liveSort = null; }
  _liveSort = makeSortable(grid, {
    items: function(){
      return Array.prototype.slice.call(grid.querySelectorAll('[data-sort-id]'))
        .map(function(el){ return { id: el.getAttribute('data-sort-id'), el: el }; });
    },
    mode: 'swap',
    onCommit: function(ids){ saveOrder('rl-order-live', ids); }
  });
}

/* 按给定 id 顺序原地重排已有 DOM 节点（不重绘数据、不丢事件） */
function reorderDomById(container, ids){
  if (!container) return;
  const map = {};
  Array.prototype.slice.call(container.querySelectorAll('[data-sort-id]'))
    .forEach(function(el){ map[el.getAttribute('data-sort-id')] = el; });
  ids.forEach(function(id){ if (map[id]) container.appendChild(map[id]); });
}

/* 日常拖完弹窗：确认是否把顺序同步到实时。三分支：
   同步=日常+实时都存；不同步=只存日常；取消=日常也不存、DOM 回滚到旧顺序。 */
var _pendingGcardOrder = null;
var _pendingGcardFrom = null;
function askSyncOrder(ids, fromIds){
  _pendingGcardOrder = ids.slice();
  _pendingGcardFrom = Array.isArray(fromIds) ? fromIds.slice() : ids.slice();
  const m = document.getElementById('sync-order-modal');
  if (m) m.hidden = false;
}
function closeSyncOrder(){ const m = document.getElementById('sync-order-modal'); if (m) m.hidden = true; }
/* 2A：混排顺序里只取游戏 id（cd- 开头的自定义 id 忽略），保持相对顺序 */
function gameIdsOf(ids){
  return (ids || []).filter(function(id){ return String(id).indexOf('cd-') !== 0; });
}
function confirmSyncYes(){
  const ids = _pendingGcardOrder || [];
  const gameIds = gameIdsOf(ids);
  saveOrder('rl-order-overview', ids);
  saveOrder('rl-order-live', gameIds);
  reorderDomById(document.querySelector('#h-stats .gcards'), ids);
  reorderDomById(document.getElementById('live-grid'), gameIds);
  closeSyncOrder(); toast('已同步到实时体力');
}
function confirmSyncNo(){
  saveOrder('rl-order-overview', _pendingGcardOrder || []);
  closeSyncOrder();
}
function cancelSyncOrder(){
  // 不落库：日常 DOM 回滚到拖动前顺序（_finish 传来的 startIds）
  const grid = document.querySelector('#h-stats .gcards');
  if (grid) reorderDomById(grid, _pendingGcardFrom || []);
  closeSyncOrder();
}
(function bindSyncOrderModal(){
  const yes = document.getElementById('sync-order-yes');
  const no = document.getElementById('sync-order-no');
  const cancel = document.getElementById('sync-order-cancel');
  const x = document.getElementById('sync-order-x');
  const mask = document.getElementById('sync-order-modal');
  if (yes) yes.addEventListener('click', confirmSyncYes);
  if (no) no.addEventListener('click', confirmSyncNo);
  if (cancel) cancel.addEventListener('click', cancelSyncOrder);
  if (x) x.addEventListener('click', cancelSyncOrder);
  if (mask) mask.addEventListener('click', function(e){ if (e.target === mask) cancelSyncOrder(); });
})();

/* ▲▼ 微调：有选中点 → 改库；没选中 → 只改输入框 */
let rlMoveTimer = null;
/* 立即落库：拖动松手走这条，0 延迟 */
async function rlSaveMove(from, to){
  const list = currentTimes();
  if (from == null || list.indexOf(from) < 0) {   // 选中态已失效，退回只读
    selTime = null; moveFrom = null; rlPaintSel(); return false;
  }
  if (to === from) return true;
  if (list.indexOf(to) >= 0) {
    toast('这个时间点已经有了', true);
    selTime = from; renderRuler(currentTimes()); rlPaintSel(); return false;
  }
  const next = list.map(function(x){ return x === from ? to : x; })
                   .sort(function(a, b){ return rlStr2Mins(a) - rlStr2Mins(b); });
  const ok = await saveTimes(next);
  if (ok) { selTime = to; moveFrom = to; rlPaintSel(); }
  else { selTime = from; renderRuler(currentTimes()); rlPaintSel(); }
  return ok;
}
/* ▲▼ 连点用 450ms 防抖，只发最后一次 */
function rlMoveTo(t){
  clearTimeout(rlMoveTimer);
  rlMoveTimer = setTimeout(function(){ rlSaveMove(moveFrom, t); }, 450);
}
function rlNudge(delta){
  const input = document.getElementById('d-new-time');
  if (!input) return;
  const base = rlStr2Mins(selTime != null ? selTime : input.value);
  if (base == null) { toast('请先选择时间', true); return; }
  const t = rlMins2Str(base + delta);
  input.value = t;
  if (selTime == null) return;            // 未选中 → 只改输入框，等用户点「添加」
  selTime = t; rlPaintSel(); rlMoveTo(t);
}
document.getElementById('btn-time-up').addEventListener('click', function(){ rlNudge(1); });
document.getElementById('btn-time-down').addEventListener('click', function(){ rlNudge(-1); });

/* ---- 添加时间点：先弹确认框，框内 ▲▼ 微调 1 分钟，确定后才写入 ---- */
/* 弹窗里的时间以输入框为准（可直接键入），▲▼ 只是改这个框的值 */
function rlAddVal(){
  const v = document.getElementById('addtime-val');
  const m = v ? String(v.value || '').match(/^(\d{1,2}):(\d{2})$/) : null;
  return m ? String(+m[1]).padStart(2, '0') + ':' + m[2] : null;
}
function rlOpenAddTime(t, editFrom){
  const box = document.getElementById('addtime-modal');
  const val = document.getElementById('addtime-val');
  const title = document.getElementById('addtime-title');
  const ok = document.getElementById('addtime-ok');
  if (!box || !val) {                  // 兜底：弹窗缺失时退回原来的直接添加
    const input = document.getElementById('d-new-time');
    if (input) input.value = t;
    addTime(); return;
  }
  rlEditFrom = (editFrom != null) ? editFrom : null;
  if (title) title.textContent = rlEditFrom != null ? '修改提醒时间点' : '添加提醒时间点';
  if (ok) ok.textContent = rlEditFrom != null ? '确定修改' : '确定添加';
  val.value = t;
  box.hidden = false;
  rlStepHint(null);
  try { val.focus(); val.select && val.select(); } catch (e) {}
}
function rlCloseAddTime(){
  const box = document.getElementById('addtime-modal');
  if (box) box.hidden = true;
  rlStepHint(null);
  rlEditFrom = null;
  const title = document.getElementById('addtime-title');
  const ok = document.getElementById('addtime-ok');
  if (title) title.textContent = '添加提醒时间点';
  if (ok) ok.textContent = '确定添加';
}
function rlStepHint(step){
  const h = document.getElementById('addtime-hint');
  if (!h) return;
  h.textContent = step
    ? ('松开停止 · 当前步长 ' + (step >= 60 ? '1 小时' : step + ' 分钟'))
    : '可直接输入时间；点 ▲▼ 调 1 分钟，长按连续调整（10 分钟 / 1 小时）';
}
function rlAddStep(delta){
  const cur = rlAddVal();
  if (cur == null) return;
  const m = rlStr2Mins(cur);
  if (m == null) return;
  const val = document.getElementById('addtime-val');
  if (val) val.value = rlMins2Str(m + delta);
}
function rlConfirmAddTime(){
  const t = rlAddVal();
  if (t == null) { toast('时间格式不对，应为 HH:MM', true); return; }
  const from = rlEditFrom;              // 先抓住编辑来源，关闭弹窗会清空它
  const input = document.getElementById('d-new-time');
  if (input) input.value = t;
  rlCloseAddTime();
  if (from != null) {                  // 编辑已有时间点：用新值替换旧值（保持排序、去重）
    const list = currentTimes();
    if (list.indexOf(t) >= 0 && t !== from) { toast('这个时间点已经有了', true); return; }
    const next = list.map(function(x){ return x === from ? t : x; })
                     .sort(function(a, b){ return rlStr2Mins(a) - rlStr2Mins(b); });
    saveTimes(next);
    return;
  }
  addTime();                            // 纯新增：仍走原有的去重 + 保存链路
}
document.getElementById('addtime-up').addEventListener('click', function(){ rlAddStep(1); });
document.getElementById('addtime-down').addEventListener('click', function(){ rlAddStep(-1); });
document.getElementById('addtime-ok').addEventListener('click', rlConfirmAddTime);
document.getElementById('addtime-cancel').addEventListener('click', rlCloseAddTime);
document.getElementById('addtime-x').addEventListener('click', rlCloseAddTime);
document.getElementById('addtime-modal').addEventListener('click', function(e){
  if (e.target === this) rlCloseAddTime();          // 点遮罩空白处关闭
});
document.addEventListener('keydown', function(e){
  if (rlReloadKey(e)) return;   // F5 / Ctrl+R：刷新页面（判定见文件末尾「刷新快捷键」）
  const box = document.getElementById('addtime-modal');
  if (!box || box.hidden) return;
  if (e.key === 'Escape') rlCloseAddTime();
  else if (e.key === 'Enter') { e.preventDefault(); rlConfirmAddTime(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); rlAddStep(1); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); rlAddStep(-1); }
});

/* ▲▼ 长按连发：按住 450ms 后每 220ms 走一步，步长随按住时长升级
   1 分钟 →（>1.2s）10 分钟 →（>2.5s）1 小时，松手停止。
   长按结束时浏览器仍会补一次 click（会多走 ±1 分钟），这里在父级捕获阶段挡掉 */
function rlBindLongPress(id, delta, apply, hint){
  const btn = document.getElementById(id);
  if (!btn) return;
  let arm = null, tick = null, t0 = 0, repeated = false;
  function stop(){ clearTimeout(arm); clearInterval(tick); arm = tick = null; }
  btn.addEventListener('pointerdown', function(e){
    if (e.button !== 0) return;
    repeated = false; t0 = Date.now(); stop();
    arm = setTimeout(function(){
      tick = setInterval(function(){
        const held = Date.now() - t0;
        const step = held > 2500 ? 60 : (held > 1200 ? 10 : 1);
        repeated = true;
        apply(delta * step);
        if (hint) hint(step);
      }, 220);
    }, 450);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(function(ev){
    btn.addEventListener(ev, function(){ stop(); if (hint) hint(null); });
  });
  const p = btn.parentElement;
  if (p) p.addEventListener('click', function(e){
    if (repeated && e.target === btn) { e.stopPropagation(); repeated = false; }
  }, true);
}
rlBindLongPress('addtime-up', 1, rlAddStep, rlStepHint);
rlBindLongPress('addtime-down', -1, rlAddStep, rlStepHint);
rlBindLongPress('btn-time-up', 1, rlNudge, null);
rlBindLongPress('btn-time-down', -1, rlNudge, null);

document.getElementById('btn-catch-up').addEventListener('click', saveCatchUp);

let daemonBusy = false;
async function controlDaemon(action){
  const dt = document.getElementById('daemon-toggle');
  if (!dt || daemonBusy) return;
  daemonBusy = true;
  dt.disabled = true;
  /* 死命令：点停止 = 前端 heartbeatTimer 立刻停 + 后端 /api/daemon/stop 真停进程，
     两件事必须同时发生；若后端失败，finally 的 loadSchedule 会把状态纠回来。
     拨杆开关（2026-11-12 用户裁决）：checked=运行，操作中禁用防 3s 轮询翻杆 */
  if (action === 'stop') stopHeartbeat();
  try {
    const d = await postJSON('/api/daemon/' + action, {});
    if (d.daemon) renderDaemon(d.daemon);
    const okMsg = action === 'stop'
      ? '已停止本次运行（开机自启设置不变）'
      : (d.message || '已启动守护进程');
    toast(d.ok ? okMsg : (d.message || '操作失败'), !d.ok);
  } catch (e) {
    toast('操作失败：' + e, true);
  } finally {
    daemonBusy = false;
    dt.disabled = false;
    loadSchedule();
  }
}

document.getElementById('daemon-toggle').addEventListener('change', function(){
  controlDaemon(this.checked ? 'start' : 'stop');
});
document.getElementById('btn-dev-save').addEventListener('click', saveDevice);
document.getElementById('btn-dev-shuffle').addEventListener('click', shuffleDevice);
document.getElementById('btn-dev-reset').addEventListener('click', resetDevice);

/* 查询代理（设备伪装页）：读取随 /api/device，保存独立端点 */
const proxySave = document.getElementById('btn-proxy-save');
if (proxySave && !proxySave.dataset.bound) {
  proxySave.dataset.bound = '1';
  proxySave.addEventListener('click', async function(){
    const box = document.getElementById('query-proxy');
    const hint = document.getElementById('proxy-hint');
    proxySave.disabled = true;
    try {
      const d = await postJSON('/api/query/proxy', { proxy: box.value });
      if (!d.ok) { toast(d.message || '保存失败', true); return; }
      toast(d.message || '已保存');
      if (hint) hint.textContent = d.proxy
        ? '已配置代理出口，米游社查询将经此连接'
        : '未配置，米游社查询直连';
    } catch (e) {
      toast('保存失败：' + e.message, true);
    } finally {
      proxySave.disabled = false;
    }
  });
}

/* ========================= 信息查询 ========================= */
let liveLoaded = false;    // 本次会话已经发起过实时请求
let liveRendered = false;  // 页面上已有可展示的数据（缓存或实时），占位符不再覆盖
let liveRetryTimer = null; // 本地服务空窗期的自动重连定时器（4 秒一探）
/* 每日报表数据自动轮询（2026-10-31）：守护进程在后台定时写入历史，
   打开着的页面原来永远不知道——概览"一直显示不了"的根因之一。
   页签激活时每 60 秒拉一次（loadHistory 走 GET 不触发巡检；
   loadLive(false) 走 45 秒缓存，两个都轻）。 */
setInterval(function(){
  if (activeTab !== 'history') return;
  loadHistory();
  loadLive(false);
}, 60000);

function loadQuery(){
  loadActivities();
  if (!liveLoaded) loadLive(false);
}

/* 把 /api/live 结果整理成 gid → {finished, tasks, 体力信息} 的映射。
   只有拿到"当日数据"的游戏才进入映射 —— 它的完成状态有"发言权"，
   KPI 与迷你卡以它为准；查询失败、待上线更新、未创建角色的都没有当日记录，
   回落巡检历史。 */
function buildLiveMap(d){
  const map = {};
  (d.games || []).forEach(function(g){
    if (!g.ok || g.no_account) return;
    /* stale（04:00 归零 / 每日活跃未解锁 / 崩3风控）也进表——体力节点是
       真实可用的（2026-11-09 用户实测：鸣潮/战双未解锁场景概览卡体力被
       吞成「查询后显示」）。只是 stale 不带 finished/tasks 判定（数据待
       更新，没有完成度语义），消费方一律以 finished != null 守卫回落 */
    const entry = {};
    if (g.resource && g.resource.percent != null) {
      entry.name = g.resource.name;
      entry.current = g.resource.current;
      entry.maximum = g.resource.maximum;
      entry.percent = g.resource.percent;
      entry.recover = g.resource.recover;
    }
    if (!g.stale) {
      entry.finished = !!g.finished;
      entry.tasks = (g.tasks || []).map(function(t){
        return { name: t.name, done: !!t.done, progress: t.progress || '' };
      });
    }
    map[g.game] = entry;
  });
  return map;
}

/* 任务明细 → "委托 0/4 · 实训 0/500" 式进度串；无进度语义的任务用 ✓/✗ */
function taskProgressHtml(tasks){
  const parts = (tasks || []).map(function(t){
    const label = escHtml(t.name);
    if (t.progress) {
      const hit = /(\d+)\s*\/\s*(\d+)/.exec(t.progress);
      const txt = hit ? (parseInt(hit[1], 10) + '/' + parseInt(hit[2], 10)) : escHtml(t.progress);
      return '<span class="tp-item' + (t.done ? '' : ' tp-miss') + '">' + label +
             ' <b class="mono">' + txt + '</b></span>';
    }
    return '<span class="tp-item' + (t.done ? '' : ' tp-miss') + '">' + label +
           ' <b>' + (t.done ? '✓' : '✗') + '</b></span>';
  });
  return parts.length ? '<div class="gcard-tasks">' + parts.join('<i class="tp-sep">·</i>') + '</div>' : '';
}

/* ---------- 体力预计满员时间（事前规划） ----------
   数据优先级：API 恢复字段（resource.recover = 后端统一化的距满秒数，
   原神/崩铁/终末地有）> RECOVERY_RATE_PER_MIN 常数表（方舟等接口不给恢复字段的走这里）。
   输出静态文案「预计 22:45 满」：目标时刻由查询数据推出，不引入新 timer（倒计时纪律），
   不写 localStorage；页面常驻时以「信息查询」最新一次结果为准。
   已满 → 「已满」；剩余不足 1 小时 → .eta-soon 橙色；数据缺失 → 空串。 */
const RECOVERY_RATE_PER_MIN = {
  genshin: 8, starrail: 6, zzz: 6, arknights: 6, endfield: 6, wuwa: 10, pgr: 10, bh3: 10
};
function staminaEtaHtml(gid, resource){
  if (!resource || resource.current == null || resource.maximum == null) return '';
  const cur = Number(resource.current), max = Number(resource.maximum);
  if (!(max > 0)) return '';
  if (cur >= max) return '<span class="eta">已满</span>';
  let seconds = null;
  if (resource.recover != null && Number(resource.recover) > 0) {
    seconds = Number(resource.recover);            // API 真值优先
  } else {
    const rate = RECOVERY_RATE_PER_MIN[gid];
    if (rate > 0) seconds = (max - cur) * rate * 60;
  }
  if (!seconds || seconds <= 0) return '';
  const pad = function(n){ return (n < 10 ? '0' : '') + n; };
  let text;
  if (seconds >= 86400) {
    text = '预计 ' + (Math.round(seconds / 8640) / 10) + ' 天后满';
  } else {
    const target = new Date(Date.now() + seconds * 1000);
    text = '预计 ' + pad(target.getHours()) + ':' + pad(target.getMinutes()) + ' 满';
  }
  return '<span class="eta' + (seconds < 3600 ? ' eta-soon' : '') + '">' + text + '</span>';
}

function renderLive(d){
  const box = document.getElementById('live-grid');
  const hint = document.getElementById('live-hint');
  if (!box) return;
  if (!d || d.ok === false) {
    /* 引擎可达但返回业务错误（如实时查询内部失败）——才叫「查询失败」；
       本地服务本身不通走下面的 catch 分支，两种语义彻底分开 */
    if (!liveRendered) {
      box.innerHTML = '<div class="emptybox">' +
        escHtml((d && d.message) || '游戏查询失败，请点「刷新」重试或查看运行日志') + '</div>';
      if (hint) hint.textContent = '';
    }
    return;
  }
  liveRendered = true;
  window.__liveMap = Object.assign(window.__liveMap || {}, buildLiveMap(d));
  const games = d.games || [];
  /* 只读曝光原始结果（含失败/待更新/未创建角色），供概览卡判断"查询失败"。
     buildLiveMap 会把这些态过滤掉（KPI/表格的既有语义不动）。
     2026-11-01：失败态原本在概览卡回落成灰字"今日无数据"，把
     "需要动手查凭证"伪装成了"没有信息"，所以必须留一份原文。 */
  window.__liveAll = games;
  if (!games.length) {
    /* 三态文案（2026-11-05 P6-3）：「没有启用」与「没绑凭证」是两回事——
       账号页开关全开但没扫码时，旧文案把用户引去开开关，越开越糊涂 */
    const accs = window.__accounts || {};
    const enabledIds = Object.keys(accs).filter(function(k){
      return accs[k] && accs[k].enabled;
    });
    const boundN = enabledIds.filter(function(k){
      return accs[k] && accs[k].has_credential;
    }).length;
    let msg, extra = '';
    if (!enabledIds.length) msg = '没有启用的账号。';
    else if (!boundN) {
      msg = '启用的账号都还没绑定凭证——去「账号与通知」绑定后再来。';
      /* 2026-11-16：空态自带可点的绑定入口（点击行为走 document 委托） */
      extra = '<button class="btn sm" id="live-go-bind">去绑定账号</button>';
    }
    else msg = '暂无实时数据（凭证可能失效或角色未创建），稍后重试或查运行日志。';
    box.innerHTML = '<div class="emptybox">' + msg + extra + '</div>';
  } else {
    /* 每游戏一张便笺卡（HoYoLAB 实时便笺形态）：卡片直接作为网格子项
       （不加包装层——包装 div 会独占一条网格轨道，把卡片挤成竖排） */
    box.innerHTML = orderGames(games, 'rl-order-live').map(function(g){
      const name = escHtml(g.game_name || g.game);
      const head = '<div class="live-card-head">' + gameIconHtml(g.game) +
        '<b class="live-name">' + name + '</b>';
      /* 风控冷却中（2026-11-01）：命中 1034/10041 的游戏 6 小时内后端不再发起
         实时查询 —— 展示缓存数据 + 冷却徽章，绝不红叉诱使用户再点刷新 */
      if (g.cooled) {
        const left = g.cooldown_left_minutes || 0;
        const leftTxt = left >= 60
          ? (Math.round(left / 6) / 10) + ' 小时'
          : left + ' 分钟';
        let body = '<div class="live-msg dim">实时查询已暂停（' + leftTxt +
          '后自动恢复）：命中风控后不再向米游社发请求，避免加深标记。' +
          '下方为上次缓存数据。</div>';
        if (g.resource && g.resource.current != null) {
          body = '<div class="live-res"><b class="mono">' + g.resource.current +
            ' <span class="dim">/ ' + (g.resource.maximum == null ? '?' : g.resource.maximum) +
            '</span></b><span class="dim">' + escHtml(g.resource.name || '') + '</span></div>' + body;
        }
        /* 结构对照其它分支：head 自身不带闭合标签，紧跟的 </div> 闭合的是
           .live-card-head；body 之后必须再补一个 </div> 才闭合 .live-card。
           2026-11-05 修复：原写法漏了末尾这个（只有 1 个 </div>），导致整张卡
           不闭合、后续游戏卡全被吞进第一张里，网格塌成一列、卡高变 0。 */
        return '<div class="live-card" data-sort-id="' + escHtml(g.game) + '" style="--gc:' + gameDotColor(g.game) + '">' + head + '</div>' + body + '</div>';
      }
      /* 2026-11-09 用户裁决：实时体力 = 纯体力视图，与日常进度无关——
         无体力数据的游戏（失败/待上线/未建号/未解锁）不在这里出现，
         其状态由日常概览的日常进度行承接。冷却卡保留（缓存体力仍可用） */
      if (g.placeholder || !g.ok || g.no_account) return '';
      let r = g.resource;
      if (!r || r.current == null) return '';   /* 含未解锁/风控：概览承接 */
      const pct = (r.percent == null) ? 0 : r.percent;
      const max = (r.maximum == null) ? '?' : r.maximum;
      /* 绝区零边界标注（2026-11-09 实测）：米游社接口对电量满时把道具溢出
         截断在 max——游戏内 300 接口只报 240，且无备用字段可推算。
         满格时悬浮说明，防止「游戏内明明更多」的困惑。 */
      const capTip = (g.game === 'zzz' && r.current != null && max != '?' &&
                      r.current >= r.maximum)
        ? ' title="体力已满。米游社接口不返回溢出部分，游戏内用道具超出 240 的体力无法显示。"'
        : '';
      return '<div class="live-card" data-sort-id="' + escHtml(g.game) + '" style="--gc:' + gameDotColor(g.game) + '">' + head + '</div>' +
        '<div class="live-res"' + capTip + '><b class="mono">' + r.current +
        ' <span class="dim">/ ' + max + '</span></b><span class="dim">' +
        escHtml(r.name) + '</span></div>' +
        '<div class="bar"><i class="' + (pct >= 85 ? 'hot' : '') +
        '" style="width:' + pct + '%"></i><i class="progress-glow' +
        (pct >= 85 ? ' hot' : '') + '" style="left:' + pct + '%"></i></div>' +
        '<div class="live-eta"><span class="dim">' + pct + '%</span>' +
        staminaEtaHtml(g.game, r) + '</div>' +
        '</div>';
    }).join('');
  }
  if (hint) {
    hint.textContent = '查询时间 ' + (d.generated_at || '-') +
      (d.cached ? (d.stale ? '（历史缓存 · 点「刷新」获取实时）' : '（45 秒内缓存）') : '');
  }
  // 实时数据到手后重绘合并概览（游戏卡体力行更新）。
  // 弹窗待确认 / 正在拖动时跳过：否则后台轮询重绘会把待提交的新顺序弹回旧序（reviewer #2）
  const syncOpen = document.getElementById('sync-order-modal') &&
                   !document.getElementById('sync-order-modal').hidden;
  if (!syncOpen && !document.body.classList.contains('rl-dragging')) renderOverview();
  bindLiveSort();
  renderKpiResin(d);
  /* 实时结果一到手就重算「今日完成」KPI：live 说已完成的立刻计入，
     不等下一次巡检落盘 —— KPI 与表格永远对得上 */
  if (lastHistory) renderKpiToday(lastHistory);
}

/* ========================= 刷新反馈（转圈按钮） =========================
   2026-11-01 减法裁决：撤掉卡片闪光与整页白闪（Oil UI「每页 1-2 处
   exceptional」）——转圈按钮已是充分反馈，页面唯一的强调动效留给
   体力临满的紧迫度。 */
function btnSpin(btn, promise){
  /* 按钮进入转圈态；promise 落定（无论成败）恢复原文字并让所属卡片闪光 */
  if (!btn) return promise;
  const orig = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span>';
  const done = function(){
    btn.disabled = false;
    btn.innerHTML = orig;
  };
  promise.then(done, done);
  return promise;
}

function loadLive(force){
  const btn = document.getElementById('btn-live-refresh');
  const box = document.getElementById('live-grid');
  /* 打开控制台（首次加载）发 refresh=auto：服务端按磁盘缓存年龄决定
     真查还是秒开（阈值 10 分钟，服务端时钟判定）——
     「每次打开都强刷」实测让 F5 也要白等 ~14 秒，按年龄放行两头兼顾 */
  if (!liveLoaded) force = 'auto';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span>'; }
  /* 已有缓存渲染的表格时不再打占位符 —— 静默刷新，数据到了平滑替换 */
  if (box && !liveRendered) box.innerHTML = '<div class="emptybox">正在查询，请稍候…</div>';
  kpiBusy(true);
  return fetch('/api/live' + (force ? '?refresh=' + force : ''))
    .then(function(r){ return r.json(); })
    .then(function(d){
      liveLoaded = true;
      renderLive(d);
      if (d && d.ok !== false) cacheSet('live', d);   // 落缓存，下次秒开
    })
    .catch(function(){
      /* 本地服务不通（换装/引擎重启空窗）——不是游戏查询失败，别再误导用户 */
      if (box && !liveRendered) {
        box.innerHTML = '<div class="emptybox">本地服务未就绪，正在自动重连…<br>' +
          '<span style="font-size:12px;color:var(--muted)">（若刚更新过程序，等几秒即可恢复）</span></div>';
        if (typeof liveRetryTimer !== 'undefined') clearTimeout(liveRetryTimer);
        liveRetryTimer = setTimeout(function(){ loadLive(false); }, 4000);
      }
    })
    .then(function(){
      kpiBusy(false);
      if (btn) { btn.disabled = false; btn.textContent = '刷新'; }
    });
}

function renderActHint(d){
  const hint = document.getElementById('act-hint');
  if (!hint) return;
  d = d || {};
  const parts = [];
  if (d.last_error) {
    parts.push('上次拉取失败（沿用旧数据）：' + d.last_error);
  } else if (d.fetched_at) {
    parts.push('数据更新于 ' + d.fetched_at);
  }
  if (d.ignored_count > 0) {
    parts.push('已删除 ' + d.ignored_count + ' 个');
  }
  hint.innerHTML = escHtml(parts.join(' · ')) +
    (d.ignored_count > 0 ? ' <a class="act-restore" id="act-restore">查看详情</a>' : '');
  const restore = document.getElementById('act-restore');
  if (restore) restore.addEventListener('click', openActDel);
}

/* 游戏头像：按 game_id 硬绑定官方图标。
   ICON_STAMP 由后端按图片 mtime 注入，换图后 URL 必变，不会被 WebView2 缓存坑。 */
const ICON_STAMP = '__ICON_STAMP__';
const GAME_ICON = {
  genshin: '/static/icons/genshin',
  starrail: '/static/icons/starrail',
  zzz: '/static/icons/zzz',
  arknights: '/static/icons/arknights',
  endfield:  '/static/icons/endfield',
  wuwa:      '/static/icons/wuwa',
  pgr:       '/static/icons/pgr',
  bh3:       '/static/icons/bh3',
  miyoushe:  '/static/icons/miyoushe',
  kuro:      '/static/icons/kuro',    // 库街区 App 官方图标（平台与游戏分开）
  skland:    '/static/icons/skland'
};

/* 图标定义就绪后，把账号绑定页选择卡的静态占位换成官方图标 */
fillSelIcons();

/* 扫码胶囊平台图标：与游戏图标同一资产链路（/static/icons + mtime 戳），
   emoji 仅作水合前的占位，身份层不再依赖 emoji 渲染 */
function fillCapIcons(){
  document.querySelectorAll('.cap-ico[data-plat]').forEach(function(el){
    const tmp = document.createElement('div');
    tmp.innerHTML = selIconHtml(el.getAttribute('data-plat'), '');
    const node = tmp.firstChild;
    if (node) { el.textContent = ''; el.appendChild(node); }
  });
}
fillCapIcons();

function actIconHtml(it){
  /* 跨游戏合成卡：图标 = HopOn logo（蓝底 H 方块），不再冒充首个游戏 */
  if (it.cross_game) {
    return '<span class="act-icon act-logo">H</span>';
  }
  const base = GAME_ICON[it.game];
  if (!base) {
    return '<span class="act-icon ph">' +
      escHtml(String(it.game_name || '?').slice(0, 1)) + '</span>';
  }
  const v = ICON_STAMP.indexOf('__') === 0 ? '' : '?v=' + ICON_STAMP;
  return '<img class="act-icon" width="24" height="24" alt="' +
    escHtml(it.game_name || '') + '" src="' + base + '.png' + v +
    '" srcset="' + base + '@2x.png' + v + ' 2x">';
}

/* '2026-10-29 04:00:00' -> '10-29 04:00'（卡片头部精确到分） */
function shortRange(s){
  const m = String(s || '').match(/\d{4}-(\d{2})-(\d{2})[ T](\d{2}:\d{2})/);
  return m ? m[1] + '-' + m[2] + ' ' + m[3] : '';
}

/* 最紧急 1 张的紧迫度标记（只改颜色不改尺寸）：剩余 ≤24h = critical（红边+呼吸）；≤72h（ending_soon）= warn（琥珀数字） */
function actUrgencyAttr(it, isHero){
  if (!isHero || it.not_started) return '';
  const hl = +it.hours_left || 0;
  if (it.ending_soon && hl > 0 && hl <= 24) return ' data-urgency="critical"';
  if (it.ending_soon) return ' data-urgency="warn"';
  return '';
}

/* 活动是否**真的结束了**（2026-11-26 方案 B）：只看 end_time 是否已过。
   **绝不能拿 status==='已完成' 当结束判据**——星铁接口那个状态表示
   「玩家任务进度做完了」，不是「活动结束」。实例：奇库寻遗进度 120/120
   但 end_time 还剩 20 多天，被误收进「已完成」抽屉，用户以为活动过期。
   end 是后端 format 出来的 'YYYY-MM-DD HH:MM:SS'（本地时间），
   把空格换成 T 再 parse，避免部分宿主把纯空格格式当非法。*/
function actEnded(it){
  const raw = String((it && it.end) || '').trim();
  if (!raw) return false;              // 无结束时间 = 常驻/未定，不算结束
  const ms = Date.parse(raw.replace(' ', 'T'));
  if (!isFinite(ms)) return false;
  return ms <= Date.now();
}

/* isHero：最紧急的 1 张 → 2x2 英雄卡（hero class）+ 紧迫感描边；
   heroSlim=true 时只保留描边不占 2x2（英雄卡没内容可展示时不撑大片留白） */
function actCardHtml(it, isHero, heroSlim){
  const id = escHtml(it.id || '');
  const st = shortRange(it.start), en = shortRange(it.end);
  const ended = actEnded(it);
  const timeCls = ended ? 't-end' : (it.not_started ? 't-up' : 't-on');
  /* 紧迫度徽章（2026-11-01 方案 A）：≤24h 红 / ≤3 天琥珀 / 其余灰。
     档位只认后端 hours_left，缺值或非正数一律灰——绝不前端估时间 */
  const hl = +it.hours_left || 0;
  const cdCls = ended ? 'ended'
    : (it.not_started ? ''
    : (hl > 0 && hl <= 24 ? 'urgent' : (hl > 0 && hl <= 72 ? 'warn' : '')));
  // reward 为空 = 接口没给奖励明细，被兜底规则保留下来的（别假装它有原石）。
  // 2026-11-06 用户点名：奖励从标题文本里拆出来，放卡片最右端小徽章凸显
  const reward = it.reward
    ? '<span class="act-reward" title="' + escHtml(it.reward) + ' · 抽卡资源">' + escHtml(it.reward) + '</span>'
    : '';
  const prog = it.not_started ? '' : actProgHtml(it);
  /* 三段段位标记（2026-11-11 #9，与英雄卡关联）：已设档位显示「档名+阈值」，
     已推的打勾，-1 档显「关」——数据全部来自后端 payload，前端零推算 */
  const tierNames = {1: '规划', 2: '冲刺', 3: '抢救'};
  const tierBadge = (function(){
    // #12：未进入结束提醒窗口的活动不显示三段档位图标
    if (!it.ending_soon) return '';
    const set = Array.isArray(it.tiers_set) ? it.tiers_set : [];
    if (!set.some(function(t){ return t >= 0; })) return '';
    const fired = Array.isArray(it.tiers_fired) ? it.tiers_fired : [];
    const chips = set.map(function(t, i){
      const idx = i + 1;
      if (t < 0) return '<span class="act-tier off">档' + idx + '关</span>';
      const done = fired.indexOf(idx) >= 0;
      return '<span class="act-tier' + (done ? ' done' : '') + '" title="第 ' + idx +
        ' 档·' + tierNames[idx] + '：剩 ' + t + 'h 内推一次' + (done ? '（已推）' : '') +
        '">' + (done ? '✓' : '') + tierNames[idx] + ' ' + t + 'h</span>';
    }).join('');
    return '<div class="act-tiers">' + chips + '</div>';
  })();
  /* 合并组卡（2026-11-09 用户裁决三连）：成员清单不再占卡体——
     光标悬浮经 data-tip 显示全部成员；× 整组删除（逐个写黑名单）。
     卡体与普通卡同构同高 */
  const mergedList = (it.merged && it.merged.length > 1)
    ? '<div class="act-merged">' + it.merged.map(function(t, i){
        var mid = (it.merged_ids || [])[i] || '';
        return '<div class="act-mrow"><span class="mt">· ' + escHtml(t) + '</span>' +
          '<button type="button" class="act-del-m" data-member-id="' + escHtml(mid) +
          '" onclick="deleteMemberActivity(this)" title="单独删除这一项">×</button></div>';
      }).join('') + '</div>'
    : '';
  const delBtn = it.merged
    ? '<button type="button" class="act-del act-del-g" onclick="deleteMergedActivity(this)" data-del-merged="' +
      escHtml((it.merged_ids || []).join(',')) + '" title="整组删除，之后这 ' +
      it.merged.length + ' 项都不再提醒">×</button>'
    : '<button type="button" class="act-del" data-del="' + id +
      '" title="删除，之后不再提醒">×</button>';
  const memberTip = (it.merged && it.merged.length > 1)
    ? ' data-tip="同止成员：' + escHtml(it.merged.join(' · ')) + '"'
    : '';
  /* #12：始末时间默认折叠，只留后端算好的倒计时；点倒计时才展开起止 */
  const startsEnds = '<div class="act-time t-detailed ' + timeCls + '">始 ' +
    (st || '时间待定') + (en ? ' · 止 ' + en : '') + '</div>';
  const cdHtml = it.countdown
    ? '<button type="button" class="act-cd act-cd-toggle ' + cdCls +
      '" title="点击看起止时间">' + escHtml(it.countdown) + '</button>'
    : '<div class="act-cd ' + cdCls + '">' + escHtml(it.countdown || '') + '</div>';
  return '<div class="card acard' + (isHero && !heroSlim ? ' hero' : '') + '"' +
    actUrgencyAttr(it, isHero) + ' data-id="' + id + '"' + memberTip +
    ' style="--gc:' + (it.cross_game ? 'var(--brand)' : gameDotColor(it.game)) + '">' +
    '<div class="acard-top"><span class="act-game">' + actIconHtml(it) +
      '<span class="act-name">' + escHtml(it.game_name) + '</span></span>' +
      delBtn + '</div>' +
    '<div class="acard-title"><span class="acard-title-txt" title="' + escHtml(it.title) + '">' +
      (it.merged && it.merged.length > 1
        ? '<span class="act-count-wrap">' +
          escHtml(String(it.title).replace(/ 等 \d+ 项$/, '')) +
          '<span class="act-count-anchor">' +
          '<button type="button" class="act-count-toggle" onclick="toggleMergedMembers(this)"' +
          ' title="展开/收起成员列表，可分别删除">等 ' + it.merged.length + ' 项</button>' +
          mergedList + '</span></span>'
        : escHtml(it.title)) + '</span>' + reward + '</div>' +
    cdHtml + startsEnds +
    tierBadge +
    prog +
    '</div>';
}

/* 36/36 这类文本进度 -> 进度条；解析不出就不画 */
function actProgHtml(it){
  const m = String(it.progress || '').match(/(\d+)\s*\/\s*(\d+)/);
  if (!m) return '';
  const a = +m[1], b = +m[2];
  if (!b) return '';
  const pct = Math.min(100, Math.round(a / b * 100));
  return '<div class="act-prog"><span class="sbar"><i style="width:' + pct + '%"></i></span>' +
    '<span class="mono">' + a + '/' + b + '</span></div>';
}

/* 找最紧急的 1 张（剩余小时最小且 >0），做 2x2 英雄卡 + data-urgency 标记 */
/* 卡里有没有「可看的内容」：进度条、奖励明细，或合并组卡的成员清单。
   2x2 英雄卡只有内容足才配占（纯文字卡占 2x2 = 大片留白，
   2026-11-05 P6-2 实测空置 241px） */
function actHasContent(it){
  return actProgHtml(it) !== '' || !!it.reward || !!(it.merged && it.merged.length > 1);
}

/* 同游戏同截止的合并组卡（仅「即将结束」窗口内，窗口随用户设置
   app.activity_alert_days 走——后端随 payload 给 window_hours）：
   标题=首活动「等 N 项」，奖励去重拼接；进度不并（各自口径不同，
   硬加会误导）；成员明细由 actCardHtml 的小字列表展示；× 不渲染
   （窗口过了自然拆回，拆回后单卡再删） */
function buildMergedItem(members){
  const first = members[0];
  const rewards = [];
  members.forEach(function(x){
    String(x.reward || '').split(/[、,，;；]/).forEach(function(r){
      const t = r.trim();
      if (t && rewards.indexOf(t) < 0) rewards.push(t);
    });
  });
  var gameSet = [];
  members.forEach(function(x){
    if (x.game && gameSet.indexOf(x.game) < 0) gameSet.push(x.game);
  });
  return Object.assign({}, first, {
    id: 'merged:' + members.map(function(x){ return x.id || ''; }).join('|'),
    cross_game: gameSet.length > 1,
    title: (first.title || '') + ' 等 ' + members.length + ' 项',
    reward: rewards.join('、'),
    progress: '',
    merged: members.map(function(x){
      /* 跨游戏合并：所有成员都带游戏名前缀（第一个成员也不例外——
         卡头图标已是 HopOn logo，成员行不标游戏名就无从归属，用户实证）；
         同游戏合并维持原逻辑（重复前缀无意义不加） */
      var t = x.title || '';
      if (gameSet.length > 1) {
        return (x.game_name ? x.game_name + ' ' : '') + t;
      }
      return (x.game_name && x.game_name !== first.game_name ? x.game_name + ' ' : '') + t;
    }),
    merged_ids: members.map(function(x){ return x.id || ''; }),
  });
}


/* 活动视图模式：'time' 按剩余时间（默认）/ 'game' 按游戏分区（方案 A）。
   选择记忆在 localStorage('rl-actview')——与 rl-theme 同机制 */
function actViewMode(){
  return localStorage.getItem('rl-actview') === 'game' ? 'game' : 'time';
}

/* 活动视图切换开关：记忆 rl-actview，切换即免拉取重渲染（数据取 __lastActivities） */
(function bindActView(){
  const seg = document.getElementById('act-view');
  if (!seg) return;
  const paint = function(){
    const mode = actViewMode();
    seg.querySelectorAll('button').forEach(function(b){
      b.classList.toggle('on', b.dataset.view === mode);
    });
  };
  seg.addEventListener('click', function(e){
    const b = e.target.closest ? e.target.closest('button[data-view]') : null;
    if (!b || b.classList.contains('on')) return;   // 防重复触发
    localStorage.setItem('rl-actview', b.dataset.view);
    paint();
    if (window.__lastActivities) renderActivities(window.__lastActivities);
  });
  paint();
})();

function renderActivities(d){
  const list = document.getElementById('act-list');
  const uns = document.getElementById('act-unsupported');
  if (!list) return;
  d = d || {};
  window.__lastActivities = d;   // 视图切换时免拉取重渲染
  const items = d.items || [];
  if (!items.length) {
    list.innerHTML = '<div class="act-empty">' +
      '<div class="act-empty-icon"><svg class="ico"><use href="#' +
      (d.has_data ? 'i-sprout' : 'i-tray') + '"/></svg></div>' +
      '<div>' + (d.has_data
        ? '近期无即将结束的活动，安心长草'
        : '还没有活动数据，点「刷新」拉取。') + '</div>' +
      '</div>';
  } else {
    // 后端已排好序；**真正结束**（end_time 已过）的才单独进抽屉。
    // 2026-11-26 方案 B：不再拿 status==='已完成' 当结束判据——那是
    // 「玩家任务做完了」，活动可能还剩几周（奇库寻遗即此情形）。
    const ongoing = items.filter(function(x){ return x.group !== 'upcoming' && !actEnded(x); });
    const upcoming = items.filter(function(x){ return x.group === 'upcoming'; });
    const finished = items.filter(function(x){ return actEnded(x); });
    const hlOf = function(x){ const h = +x.hours_left; return h > 0 ? h : Infinity; };
    /* 显示排序（2026-11-14 用户裁决改版）：
       主键 = hours_left **向上取整到小时**——差 1 秒的两个活动显示粒度相同，
       按秒决出英雄位等于掷硬币（用户实证：绝区零 03:59:59 vs 星铁 04:00:00）；
       并列 → **未做完优先**（英雄卡=最该打的活动：进度打满的卡降位，
       无进度的合并卡按未做对待）；再平 → 「有内容可展示」优先 → 标题 zh 序。 */
    const hlCeil = function(x){ const h = +x.hours_left; return h > 0 ? Math.ceil(h) : Infinity; };
    const isActDone = function(x){
      const m = String(x.progress || '').match(/(\d+)\s*\/\s*(\d+)/);
      return !!(m && +m[2] > 0 && +m[1] >= +m[2]);
    };
    const byUrgency = function(a, b){
      const diff = hlCeil(a) - hlCeil(b);
      if (diff) return diff;
      const da = isActDone(a) ? 1 : 0, db = isActDone(b) ? 1 : 0;
      if (da !== db) return da - db;
      const ra = actHasContent(a) ? 1 : 0, rb = actHasContent(b) ? 1 : 0;
      if (ra !== rb) return rb - ra;
      return String(a.title || '').localeCompare(String(b.title || ''), 'zh');
    };
    /* 同游戏同截止合并：仅「即将结束」（hours_left ≤ 用户提醒窗口
       window_hours）时才并，平常各是各的卡 */
    const winH = +d.window_hours > 0 ? +d.window_hours : 72;
    const mergeBuckets = {};
    const mergedOngoing = [];
    ongoing.forEach(function(x){
      /* 合并桶（2026-11-09 用户需求 + 2026-11-14 用户实证修订）：
         不带游戏维度 + **小时粒度分桶**——按精确 end 秒级分桶会让
         03:59:59 vs 04:00:00 这种 1 秒差「并列」活动分家（用户实证：
         星铁支配遗忘没并入绝区零+原神合并卡）。同一小时内到期并成一卡。 */
      const h = (+x.hours_left || 0);
      const bucket = (x.ending_soon && h <= winH)
        ? 'm:' + Math.max(1, Math.ceil(h)) : null;
      if (!bucket) { mergedOngoing.push(x); return; }
      (mergeBuckets[bucket] = mergeBuckets[bucket] || []).push(x);
    });
    Object.keys(mergeBuckets).forEach(function(key){
      const members = mergeBuckets[key];
      if (members.length < 2) { mergedOngoing.push(members[0]); return; }
      members.sort(byUrgency);
      mergedOngoing.push(buildMergedItem(members));
    });
    const heroPool = mergedOngoing.slice().sort(byUrgency);
    /* 英雄卡选择（2026-11-09 三改；2026-11-16 四改加时间门槛）：最紧急优先；
       但最紧急卡「没有内容可展示」（无进度、奖励空、非组卡——鸣潮活动常这样）
       时 2x2 只会整卡留白（P6-2 的 241px 教训），此时英雄让给下一张「有内容」
       的卡，紧急卡保持小卡 + 描边。窗口内全都没内容才回落最紧急卡（slim）。
       用户实证：只剩两天的鸣潮卡把英雄卡整卡挤没了。
       2026-11-16 用户裁决：剩余时间过长的活动不该占英雄位（实证：find 跳过
       无内容紧急卡后命中剩 37 天带奖励的卡霸占 2x2）——候选只收提醒窗口内
       （定时与状态的活动提醒天数，后端随 payload 给 window_hours，与
       ending_soon 徽章/合并窗同口径）的活动，窗外一律普通网格；
       未开始（upcoming）同样不参加英雄竞选。 */
    const nearPool = heroPool.filter(function(x){
      const h = +x.hours_left;
      return h > 0 && h <= winH;
    });
    const heroIt = nearPool.find(actHasContent) || nearPool[0] || null;
    const heroSlim = !!heroIt && !actHasContent(heroIt);

    let html = '';
    if (actViewMode() === 'game') {
      /* 模式 A · 按游戏分区（方案 A）：组头 = 色点 + 游戏名 + 数量；
         组内按剩余时间升序；组间按「最近将有活动结束」升序 */
      const groups = [], byGid = {};
      mergedOngoing.concat(upcoming).forEach(function(x){
        /* 2026-11-16：英雄卡不再"通栏置顶"，进它所属的分组——
           渲染时靠 .acard.hero 的 span 2×2 占位，同组小卡 dense 补位 */
        const gid = x.game || '';
        if (!byGid[gid]) {
          byGid[gid] = { gid: gid, name: x.game_name || '未知游戏', items: [] };
          groups.push(byGid[gid]);
        }
        byGid[gid].items.push(x);
      });
      groups.forEach(function(g){
        g.items.sort(byUrgency);
        g.mins = hlOf(g.items[0]);   // 组内升序后首项即组内最早结束
      });
      groups.sort(function(a, b){ return a.mins - b.mins; });

      if (groups.length) {
        /* 英雄卡套进 act-grid 只占 2×2 轨道（2026-11-13 用户裁决：全屏下
           裸卡通栏霸整排难看；≤660px 窄容器仍有 1/-1 回退）。
           2026-11-16 用户实测修订：英雄卡不能独占一个 .act-grid——那样
           它单独撑满整排、右侧全是空白。现改为英雄进所属分组网格，
           靠 dense 自动流让同组小卡补进右侧轨道。 */
        html = groups.map(function(g){
          return '<div class="act-group">' +
            '<div class="act-group-head">' +
              '<span class="gdot" style="background:' + gameDotColor(g.gid) + '"></span>' +
              '<span class="act-group-name">' + escHtml(g.name) + '</span>' +
              '<span class="act-group-count">' + g.items.length + ' 个活动</span>' +
            '</div>' +
            '<div class="act-grid">' +
              g.items.map(function(x){ return actCardHtml(x, x === heroIt, heroSlim); }).join('') +
            '</div></div>';
        }).join('');
      }
    } else {
      /* 模式 B · 按剩余时间升序，同时间按标题首字母（localeCompare zh）；
         平坦网格无组头，最紧急一张仍是英雄卡 */
      /* 英雄强制第一位（2026-11-09 用户需求）：dense 自动流会被更紧急的
         无内容卡挤到第二行——英雄置于首位，其余照紧迫序跟排。
         2026-11-16 用户实测修订：英雄卡不能再独占一个 .act-grid（那样整排
         只剩它+右侧大片空白）；与其余卡同一网格，靠 span 2×2 占位，
         dense 自动流会把小卡填进右侧两列。 */
      const pool = mergedOngoing.concat(upcoming).filter(function(x){ return x !== heroIt; }).sort(byUrgency);
      html = '<div class="act-grid">' +
        (heroIt ? actCardHtml(heroIt, true, heroSlim) : '') +
        pool.map(function(x){ return actCardHtml(x, false); }).join('') +
        '</div>';
    }

    if (finished.length) {
      html += '<div class="act-drawer" id="act-drawer">' +
        '<button type="button" class="act-drawer-handle">已完成 · ' + finished.length + '</button>' +
        '<div class="act-drawer-body"><div class="act-grid">' +
        finished.map(function(it){ return actCardHtml(it, false); }).join('') +
        '</div></div></div>';
    }
    list.innerHTML = html;
  }
  renderActHint(d);
  if (uns) {
    const list2 = d.unsupported || [];
    uns.innerHTML = list2.length
      ? '<div class="au-title">暂不支持</div>' +
        list2.map(function(u){
          return '<span class="au-chip" title="' + escHtml(u.reason || '') + '">' +
            escHtml(u.game_name) + '</span>';
        }).join('')
      : '';
  }
}

/* 合并组卡成员列表展开/收起（「等 N 项」按钮即开关；任意 N 通用）。
   浮层 position:fixed + JS 按按钮 rect 摆位（2026-11-15 用户实证：absolute
   浮层被 .hm-scroll overflow 裁剪——卡片贴滚动容器底部时浮层整层不可见，
   表现为「按了没反应」）。滚动即收（fixed 不随内容滚，留着会脱钩）。 */
function toggleMergedMembers(btn){
  const card = btn.closest('.acard');
  if (!card) return;
  /* 开浮层前先掐掉本卡的闪光：filter 动画会劫持 fixed 定位（浮层偏回卡片
     坐标系被裁）——刷新后首渲染必闪的 950ms 内点击也会中招 */
  card.querySelectorAll('.rl-flash').forEach(function(el) {
    el.classList.remove('rl-flash');
  });
  const willOpen = !card.classList.contains('mopen');
  document.querySelectorAll('.acard.mopen').forEach(function(c) {
    if (c !== card) c.classList.remove('mopen');
  });
  card.classList.toggle('mopen', willOpen);
  const merged = card.querySelector('.act-merged');
  if (willOpen && merged) {
    const r = btn.getBoundingClientRect();
    merged.style.position = 'fixed';
    merged.style.left = Math.round(r.left) + 'px';
    merged.style.right = 'auto';
    const h = Math.min(merged.scrollHeight || 180, 180);
    merged.style.top = (r.bottom + 3 + h > innerHeight
      ? Math.max(8, r.top - 3 - h) : r.bottom + 3) + 'px';
  }
}
/* 点浮层外任意处收起（下拉菜单惯例） */
document.addEventListener('pointerdown', function(e) {
  if (!e.target.closest) return;
  document.querySelectorAll('.acard.mopen').forEach(function(card) {
    if (!card.contains(e.target)) card.classList.remove('mopen');
  });
}, { passive: true });
/* 滚动即收（fixed 浮层不随内容滚） */
window.addEventListener('scroll', function() {
  document.querySelectorAll('.acard.mopen').forEach(function(c) {
    c.classList.remove('mopen');
  });
}, { passive: true, capture: true });

/* 合并组卡分别删除：只删点名的这一项，整卡重渲保持「等 N 项」计数同步 */
async function deleteMemberActivity(btn){
  const id = btn.getAttribute('data-member-id');
  btn.disabled = true;
  try {
    const d = await postJSON('/api/activities/delete', { id: id });
    if (!d || d.ok === false) {
      toast((d && d.message) || '删除失败', true);
      btn.disabled = false;
      return;
    }
    toast('已删除该项');
    loadActivities();
  } catch (e) {
    btn.disabled = false;
    toast('删除失败：' + e, true);
  }
}

/* 合并组卡整组删除：逐个写黑名单（data-del-merged 逗号分隔的成员 id），
   全部成功后重载活动列表；部分失败如实提示 */
async function deleteMergedActivity(btn){
  const ids = (btn.getAttribute('data-del-merged') || '').split(',').filter(Boolean);
  const row = btn.closest('.acard');
  btn.disabled = true;
  let fail = 0;
  for (const id of ids) {
    try {
      const d = await postJSON('/api/activities/delete', { id: id });
      if (!d || d.ok === false) fail++;
    } catch (e) { fail++; }
  }
  if (fail) {
    btn.disabled = false;
    toast('整组删除部分失败（' + fail + '/' + ids.length + ' 项），请重试', true);
    return;
  }
  if (row) row.remove();
  toast('已删除整组 ' + ids.length + ' 项同止活动');
  loadActivities();
}

/* 打开设备信息.apk 所在文件夹（资源管理器选中文件）——
   扫码不通时的兜底：用户把 apk 用微信/QQ 传给手机 */
function openApkFolder(){
  fetch('/api/tools/open-apk-folder', { method: 'POST' })
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (!d || !d.ok) toast((d && d.error) || '打开失败', true);
      else toast(d.message || '已打开文件夹');
    })
    .catch(function(){ toastConn('无法连接本地服务'); });
}

/* 删除：立刻从界面消失，并写进 data/ignored_activities.json，之后永不提醒 */
async function deleteActivity(btn){
  const id = btn.getAttribute('data-del');
  const row = btn.closest('.acard');
  btn.disabled = true;
  try {
    const d = await postJSON('/api/activities/delete', { id: id });
    if (!d || d.ok === false) {
      toast((d && d.message) || '删除失败', true);
      btn.disabled = false;
      return;
    }
    if (row) row.remove();
    renderActivities(d);
    toast('已删除，之后不会再提醒');
  } catch (e) {
    btn.disabled = false;
    toast('删除失败：' + e, true);
  }
}

/* ---------- 已删除活动管理（2026-11-18 用户裁决，Gmail 式勾选批量）----------
   「恢复全部」升级为「查看详情」弹窗：列表（勾选框+行内恢复）+
   全部恢复 + 恢复所选。恢复走 /api/activities/restore：uids 列表=
   精确恢复（单个/勾选批量），空=全部。每次动作后 renderActivities
   （卡片与脚注立即跟上）+ 重拉弹窗列表。 */
let actdelDate = null;

function openActDel(){
  document.getElementById('actdel-modal').hidden = false;
  loadActDel();
}
function closeActDel(){
  document.getElementById('actdel-modal').hidden = true;
}
document.getElementById('actdel-x').addEventListener('click', closeActDel);
document.getElementById('actdel-modal').addEventListener('click', function(e){
  if (e.target === this) closeActDel();
});
document.addEventListener('keydown', function(e){
  if (e.key === 'Escape' && !document.getElementById('actdel-modal').hidden) closeActDel();
});

function actdelRowHtml(r){
  const meta = r.found
    ? escHtml(String(r.start || '').slice(5, 10).replace('-', '/') + ' ~ ' +
              String(r.end || '').slice(5, 10).replace('-', '/')) +
      (r.reward_text ? ' · ' + escHtml(r.reward_text) : '')
    : '<span class="dim">已过期下榜——恢复即清掉这条记录</span>';
  const ico = r.found && r.game
    ? gameIconHtml(r.game, 'gcard-ico')
    : '<span class="gcard-ico ph">?</span>';
  return '<div class="actdel-row">' +
    '<input type="checkbox" class="actdel-check" data-uid="' + escHtml(r.uid) + '">' +
    ico +
    '<div class="actdel-meta"><b>' + escHtml(r.title || r.uid) + '</b>' +
    '<small>' + (r.found ? escHtml(r.game_name || '') + ' · ' : '') + meta + '</small></div>' +
    '<button type="button" class="btn sm actdel-one" data-uid="' + escHtml(r.uid) + '">恢复</button>' +
    '</div>';
}

function actdelSyncButtons(){
  const checks = [...document.querySelectorAll('#actdel-list .actdel-check')];
  const sel = checks.filter(function(c){ return c.checked; });
  const selBtn = document.getElementById('actdel-restore-sel');
  if (selBtn) selBtn.disabled = sel.length === 0;
  if (selBtn) selBtn.textContent = sel.length ? ('恢复所选 ' + sel.length + ' 项') : '恢复所选';
  const all = document.getElementById('actdel-all');
  if (all) {
    all.checked = checks.length > 0 && sel.length === checks.length;
    all.indeterminate = sel.length > 0 && sel.length < checks.length;
  }
}

function loadActDel(){
  const list = document.getElementById('actdel-list');
  if (!list) return;
  fetch('/api/activities/ignored', { cache: 'no-store' }).then(function(r){ return r.json(); })
    .then(function(d){
      const rows = (d && d.rows) || [];
      if (!rows.length) {
        list.innerHTML = '<div class="emptybox">回收站是空的。</div>';
      } else {
        list.innerHTML = rows.map(actdelRowHtml).join('');
        list.querySelectorAll('.actdel-check').forEach(function(cb){
          cb.addEventListener('change', actdelSyncButtons);
        });
        list.querySelectorAll('.actdel-one').forEach(function(btn){
          btn.addEventListener('click', function(){
            actdelRestore([btn.getAttribute('data-uid')], btn);
          });
        });
      }
      actdelSyncButtons();
    })
    .catch(function(){
      list.innerHTML = '<div class="emptybox">读取已删除列表失败，请稍后重试。</div>';
    });
}

async function actdelRestore(uids, btn){
  if (btn) btn.disabled = true;
  try {
    const d = await postJSON('/api/activities/restore', uids ? { uids: uids } : {});
    if (!d || d.ok === false) { toast('恢复失败', true); if (btn) btn.disabled = false; return; }
    renderActivities(d);
    toast(uids ? ('已恢复 ' + uids.length + ' 项') : '已全部恢复');
    loadActDel();   // 弹窗列表刷新：恢复掉的不在列表里了
  } catch (e) {
    toast('恢复失败：' + e, true);
    if (btn) btn.disabled = false;
  }
}

document.getElementById('actdel-restore-all').addEventListener('click', function(){
  actdelRestore(null, this);
});
document.getElementById('actdel-restore-sel').addEventListener('click', function(){
  const uids = [...document.querySelectorAll('#actdel-list .actdel-check:checked')]
    .map(function(c){ return c.getAttribute('data-uid'); });
  if (uids.length) actdelRestore(uids, this);
});
document.getElementById('actdel-all').addEventListener('change', function(){
  const on = this.checked;
  document.querySelectorAll('#actdel-list .actdel-check').forEach(function(c){
    c.checked = on;
  });
  actdelSyncButtons();
});

function loadActivities(){
  fetch('/api/activities').then(function(r){ return r.json(); })
    .then(renderActivities)
    .catch(function(){
      const list = document.getElementById('act-list');
      if (list) list.innerHTML = '<div class="emptybox">读取活动缓存失败，请点「刷新」。</div>';
    });
}

async function refreshActivities(){
  const btn = document.getElementById('btn-act-refresh');
  if (!btn) return;
  const old = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
  try {
    const d = await postJSON('/api/activities/refresh', {});
    if (d.ok === false) { toast(d.message || '刷新失败', true); return; }
    renderActivities(d);
    toast('活动数据已更新（' + (d.items || []).length + ' 个进行中）');
  } catch (e) {
    toast('刷新失败：' + e, true);
  } finally {
    btn.disabled = false; btn.innerHTML = old;
  }
}

/* ---------- 报表长按补录（2026-11-14 用户裁决，2026-11-18 口径更新）----------
   长按 500ms（HabitKit 同款手势，防误触）→ 确认弹窗。范围：手动项格
   （toggle_done 带 date）+ 游戏格（/api/history_override 覆盖账本，
   不动 history.json 原文——「全行可长按修正」裁决）。 */
let dlfixTimer = null, dlfixPending = null, dlfixPressing = false;
/* dlfixTimer = { cell, t0 } 按住会话（非计时器 id）：松手按 held≥300ms 判定 */

function dlfixOpen(cell) {
  if (cell) cell.classList.remove('dl-pressing');
  const isGame = !cell.hasAttribute('data-dl-id');
  const id = isGame ? cell.getAttribute('data-game') : cell.getAttribute('data-dl-id');
  const name = cell.getAttribute('data-dl-name');
  const date = cell.getAttribute('data-dl-date');
  const state = cell.getAttribute('data-dl-state');
  const manual = cell.getAttribute('data-manual') === '1';
  if (!id || !date) return;
  const isToday = !lastHistory ? false :
    ((lastHistory.days || []).some(function(r) {
      return r.is_today && r.date === date; }));
  const undo = state === 'ok';
  const dLabel = date.slice(5).replace('-', '月') + '日';
  let what;
  if (isGame) {
    what = undo
      ? (manual ? ('撤销补录：' + name + ' · ' + dLabel + '（恢复巡检记录）？')
                : ('标记为未完成：' + name + ' · ' + dLabel + '？'))
      : ('补录：' + name + ' · ' + dLabel + ' 标记为已完成？');
  } else {
    what = undo ? ('撤销：' + name + ' · ' + dLabel + ' 的打卡？')
      : (state === 'miss' ? ('补录：' + name + ' · ' + dLabel + ' 标记为已完成？')
      : ('打卡：' + name + ' · 今天已完成？'));
  }
  document.getElementById('dlfix-text').textContent = what;
  dlfixPending = { kind: isGame ? 'game' : 'manual', id: id, date: date,
                   undo: undo, isToday: isToday, manual: manual };
  document.getElementById('dlfix-modal').hidden = false;
}
function dlfixClose() {
  document.getElementById('dlfix-modal').hidden = true;
  dlfixPending = null;
}
function dlfixCell(cell) {
  return cell && cell.classList && cell.classList.contains('editable') &&
    (cell.hasAttribute('data-dl-id') || cell.hasAttribute('data-game')) ? cell : null;
}
document.addEventListener('pointerdown', function(e) {
  const cell = dlfixCell(e.target.closest('.editable'));
  if (!cell) return;
  dlfixPressing = true;
  cell.classList.add('dl-pressing');   // 按住压更深
  dlfixTimer = { cell: cell, t0: Date.now() };   // 不定时弹出——松手才算（用户裁决）
});
/* 结束清理只留 pointerup/pointercancel（2026-11-14 用户实证：果冻缩放
   会让格子从光标下「缩走」→ pointerleave 误清计时器 → 长按必失败）。
   语义改为「按住必有结果」：按住不动 500ms 必弹窗，短按早松手即取消，
   按住期间抖动/格子缩小都不取消。 */
document.addEventListener('pointerup', function() {
  const pend = dlfixTimer;
  dlfixPressing = false;
  document.querySelectorAll('.dl-pressing').forEach(function(el) {
    el.classList.remove('dl-pressing');   // 松手瞬间果冻回弹（overshoot 贝塞尔）
  });
  if (pend && Date.now() - pend.t0 >= 300) {
    dlfixTimer = null;
    dlfixOpen(pend.cell);                 // 松手才弹窗（用户裁决：不要定时弹）
  } else {
    dlfixTimer = null;                    // 短按/拖拽路过 = 不弹
  }
}, { passive: true });
document.addEventListener('pointercancel', function() {
  dlfixPressing = false;
  document.querySelectorAll('.dl-pressing').forEach(function(el) {
    el.classList.remove('dl-pressing');
  });
  dlfixTimer = null;
}, { passive: true });
/* 长按触发了弹窗时，抑制随后的 click 误触（弹窗遮罩已挡，双保险） */
document.addEventListener('contextmenu', function(e) {
  if (dlfixCell(e.target.closest('.editable[data-dl-id]'))) e.preventDefault();
});
document.getElementById('dlfix-cancel').addEventListener('click', dlfixClose);
document.getElementById('dlfix-x').addEventListener('click', dlfixClose);
document.getElementById('dlfix-modal').addEventListener('click', function(e) {
  if (e.target === this) dlfixClose();
});
document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape' && !document.getElementById('dlfix-modal').hidden) dlfixClose();
});
document.getElementById('dlfix-ok').addEventListener('click', function() {
  if (!dlfixPending) return;
  let req;
  if (dlfixPending.kind === 'game') {
    // 游戏行 = 巡检记录的报表修正（覆盖账本），不动 history.json 原文
    req = { url: '/api/history_override',
      body: { date: dlfixPending.date, game: dlfixPending.id,
              action: dlfixPending.undo
                ? (dlfixPending.manual ? 'clear' : 'undone')
                : 'done' } };
  } else {
    const body = { action: 'toggle_done', id: dlfixPending.id,
                   undo: dlfixPending.undo };
    if (!dlfixPending.isToday) body.date = dlfixPending.date;
    req = { url: '/api/custom_dailies', body: body };
  }
  fetch(req.url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req.body)
  }).then(function(r) { return r.json(); }).then(function(res) {
    dlfixClose();
    if (res.message) toast(res.message);
    /* 补录后留在原地（2026-11-14 用户裁决）：重渲染会重置滚动，先记后还 */
    const keepScroll = {};
    ['.main', '.hm-scroll', '.month-scroll'].forEach(function(sel) {
      const el = document.querySelector(sel);
      if (el) keepScroll[sel] = el.scrollTop;
    });
    const p = (typeof loadHistory === 'function') ? loadHistory() : Promise.resolve();
    const mask = document.getElementById('month-modal');
    const needMonth = mask && !mask.hidden && typeof openMonthModal === 'function';
    Promise.resolve(p).then(function() {
      if (needMonth) openMonthModal();
      Object.keys(keepScroll).forEach(function(sel) {
        const el = document.querySelector(sel);
        if (el) el.scrollTop = keepScroll[sel];
      });
    });
  }).catch(function() { dlfixClose(); });
});

/* ---------- 月报总表：长按某天 → 当天逐游戏明细（2026-11-18 用户裁决
   「每月报表也实装补录」。单游戏视图此前已接 dlfix（mc-day editable）；
   总表是全天聚合格，长按弹出逐游戏清单，点一行切一条。动作语义与
   七日报表 dlfix 完全一致：✓→撤销（人工补录用 clear），非 ✓→补录。 ---------- */
let mcdayPending = null, mcdayT0 = 0, monthdayDate = null;

document.addEventListener('pointerdown', function(e) {
  const el = e.target.closest ? e.target.closest('.mc-open') : null;
  if (!el) return;
  mcdayPending = { date: el.getAttribute('data-mc-date') };
  mcdayT0 = Date.now();
});
document.addEventListener('pointerup', function() {
  if (mcdayPending && Date.now() - mcdayT0 >= 300) {
    const d = mcdayPending.date;
    mcdayPending = null;
    openMonthDay(d);                     // 与 dlfix 同拍：松手才弹窗
  } else {
    mcdayPending = null;
  }
}, { passive: true });
document.addEventListener('pointercancel', function() { mcdayPending = null; }, { passive: true });
document.addEventListener('contextmenu', function(e) {
  if (e.target.closest && e.target.closest('.mc-open')) e.preventDefault();
});

function monthDayRows(date) {
  const d = window.__lastMonth || {};
  const row = (d.days || []).filter(function(r) { return r.date === date; })[0];
  if (!row) return null;
  return (d.games || []).map(function(g) {
    const c = (row.games || {})[g.game] || {};
    return { game: g.game, name: g.game_name,
             manual: g.game.indexOf('cd:') === 0,
             manualOverride: !!c.manual,
             finished: !!c.finished, known: !!c.known,
             mark: monthGameMark(c, row) };
  });
}

function monthDayRowHtml(r, i) {
  const stCls = r.mark === '✓' ? 'st-ok' : r.mark === '✗' ? 'st-miss' : 'st-na';
  /* 手动项（cd:）没有官方图标——gameIconHtml 的兜底取 gid 首字符，
     「cd:cd-xxx」就会亮出「C」（2026-11-18 用户实测）；与概览手动卡
     同构：取名字首字。真游戏照旧走官方图标。 */
  const ico = r.manual
    ? '<span class="gcard-ico ph">' + escHtml((r.name || '?').trim().charAt(0).toUpperCase()) + '</span>'
    : gameIconHtml(r.game, 'gcard-ico');
  return '<div class="monthday-row" data-i="' + i + '" data-game="' + escHtml(r.game) + '"' +
    (r.manual ? ' data-manual="1"' : '') + '>' +
    ico +
    '<span>' + escHtml(r.name) + '</span>' +
    '<span class="mono ' + stCls + '">' + r.mark + '</span></div>';
}

function openMonthDay(date) {
  const rows = monthDayRows(date);
  if (!rows || !rows.length) { toast('当月数据还没加载好', true); return; }
  monthdayDate = date;
  const dLabel = date.slice(5).replace('-', '月') + '日';
  document.getElementById('monthday-title').textContent = dLabel + ' · 当天明细';
  document.getElementById('monthday-list').innerHTML =
    rows.map(monthDayRowHtml).join('');
  document.getElementById('monthday-modal').hidden = false;
  document.querySelectorAll('#monthday-list .monthday-row').forEach(function(el) {
    el.addEventListener('click', function() { monthDayToggle(el); });
  });
}

function monthDayClose() {
  document.getElementById('monthday-modal').hidden = true;
  monthdayDate = null;
}
document.getElementById('monthday-x').addEventListener('click', monthDayClose);
document.getElementById('monthday-modal').addEventListener('click', function(e) {
  if (e.target === this) monthDayClose();
});
document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape' && !document.getElementById('monthday-modal').hidden) monthDayClose();
});

function monthDayToggle(el) {
  if (!monthdayDate) return;
  const game = el.getAttribute('data-game');
  const isManualItem = el.getAttribute('data-manual') === '1';
  const cur = el.querySelector('.mono').textContent;
  const isOk = cur === '✓';
  const undo = isOk;
  let req;
  if (isManualItem) {
    req = { url: '/api/custom_dailies',
            body: { action: 'toggle_done', id: game.slice(3), undo: undo,
                    date: monthdayDate } };
  } else {
    /* 与 dlfix 游戏行同语义：撤销人工补录 = clear（回巡检事实），
       撤销巡检记录 = undone；补录 = done */
    const rows = monthDayRows(monthdayDate) || [];
    const hit = rows.filter(function(r) { return r.game === game; })[0] || {};
    req = { url: '/api/history_override',
            body: { date: monthdayDate, game: game,
                    action: isOk ? (hit.manualOverride ? 'clear' : 'undone') : 'done' } };
  }
  if (el.dataset.busy) return;
  el.dataset.busy = '1';
  fetch(req.url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req.body)
  }).then(function(r) { return r.json(); }).then(function(res) {
    if (res.message) toast(res.message);
    /* 行内翻面：done→✓ / undone→✗ / clear→⋯（准确态由静默重载接管） */
    const mono = el.querySelector('.mono');
    const after = (!isOk) ? '✓' : (isManualItem ? '✗' : (req.body.action === 'clear' ? '⋯' : '✗'));
    mono.textContent = after;
    mono.className = 'mono ' + (after === '✓' ? 'st-ok' : after === '✗' ? 'st-miss' : 'st-na');
    loadMonthGrid(monthView, true);      // 底下月历静默跟上（指纹变了才重绘）
  }).catch(function() { toast('操作失败，请稍后重试', true); })
    .finally(function() { delete el.dataset.busy; });
}

/* =========================== 每日报表 =========================== */
function renderHistoryEmpty(message, detail){
  // 空状态：统计表清空，表格位置放一句人话（绝不弹红色错误条）
  const statsBox = document.getElementById('h-stats');
  if (statsBox) renderOverview();   // 无游戏数据时仍显示自定义卡（合并网格）
  const monthBadge = document.getElementById('h-month');
  if (monthBadge) monthBadge.textContent = '-';
  const tableBox = document.getElementById('h-table');
  if (!tableBox) return;
  tableBox.innerHTML =
    '<div class="emptybox">' + message +
    (detail ? '<br><span style="font-size:12px;color:var(--muted)">' + detail + '</span>' : '') +
    '</div>';
}

function gameBaseName(g){
  // 只取游戏基础名：去掉「 · 角色昵称」。
  var raw = String((g && (g.game_name || g.game)) || '');
  var cut = raw.indexOf('·');
  if (cut > 0) raw = raw.slice(0, cut);
  return raw.trim() || String((g && g.game) || '');
}

// 游戏识别色（BetterGI 式图标占位小圆点）
const GAME_DOT = {
  genshin:   '#e0a83c',
  starrail:  '#8f7ff0',
  zzz:       '#f0854b',
  arknights: '#4aa3e8',
  endfield:  '#dcc23c',
  wuwa:      '#c8a96a',
  pgr:       '#d9534f',
  bh3:       '#8f6fe8'
};
function gameDotColor(gid){
  return GAME_DOT[gid] || 'var(--brand)';
}

let lastHistory = null;

/* ---------- 本周汇总（报表页顶部横条） ----------
   数据源 = /api/history?days=7 的 days[].games{gid:{known,finished}}，
   客户端聚合，零新 API；口径与 daemon 周报（history.weekly_digest）一致：
   known = 当天查到数据，「漏」只数查过但没做完的天，整天没查过不算漏。 */
function weeklyStatsOf(d){
  const days = (d && d.days) || [];
  const tracked = (d && d.tracked) || [];
  const nameOf = {};
  (d.games || []).forEach(function(g){ nameOf[g.game] = gameBaseName(g); });
  return tracked.map(function(gid){
    let done = 0, known = 0;
    days.forEach(function(row){
      const c = (row.games || {})[gid];
      if (!c || !c.known) return;
      known++;
      if (c.finished) done++;
    });
    return { gid: gid, name: nameOf[gid] || gid, done: done, known: known, days: days.length };
  });
}

function renderWeeklyCard(d){
  /* 瘦身（2026-11-18 用户裁决 A）：逐游戏 chips 行与七日报表热力图重复，
     只留卡头「本周 vs 上周」徽章——明细由热力图承担。此函数退化为
     徽章的 done/total 初值（随后 loadWeekTrend 的百分比覆盖）。 */
  const badge = document.getElementById('week-badge');
  if (!badge) return;
  const stats = weeklyStatsOf(d);
  if (!stats.length || !stats[0].days) { badge.textContent = '-'; return; }
  let totalDone = 0;
  stats.forEach(function(s) { totalDone += s.done; });
  badge.textContent = totalDone + '/' + (stats.length * stats[0].days);
}

/* ---------- 周完成率徽章（本周 vs 上周） ----------
   /api/history?days=14 独立旁路：loadHistory 主链仍拉 7 天喂报表/KPI，
   这里另拉 14 天只喂徽章，两路互不影响、失败互不传染。
   /api/history 的 days 数组实为「最旧在前」——2026-11-01 真机实测修正：
   days[0].date=最旧日、days[last]=今天（最近 7 天表格列序同序可证；
   _summary_unsafe 的「今天在最上面」注释指 UI 呈现观感，与数组序相反），
   故 [0..6] 为上周、[7..13] 为本周。
   口径与 weeklyStatsOf / history.weekly_digest 一致：known 天才算分母，
   整天没查过不算漏；上周没数据（如全新安装）时只显示本周，不编造对比。 */
function weekRateOf(dayRows, tracked){
  let done = 0, known = 0;
  (dayRows || []).forEach(function(row){
    const games = (row && row.games) || {};
    (tracked || []).forEach(function(gid){
      const c = games[gid];
      if (!c || !c.known) return;
      known++;
      if (c.finished) done++;
    });
  });
  return known > 0 ? Math.round(done / known * 100) : null;
}

function loadWeekTrend(){
  fetch('/api/history?days=14').then(function(r){ return r.json(); })
    .then(function(d){
      const badge = document.getElementById('week-badge');
      if (!badge) return;
      const rows = (d && d.days) || [];
      const tracked = (d && d.tracked) || [];
      /* days 数组实为「最旧在前」（_summary_unsafe 按 offset 递减 append；
         最近 7 天表格的列序 10/26→11/1 同序可证）——故本周 = 末尾 7 格 */
      const cur = weekRateOf(rows.slice(7, 14), tracked);
      if (cur === null) { badge.textContent = '-'; return; }
      const prev = weekRateOf(rows.slice(0, 7), tracked);
      let html = '本周 ' + cur + '%';
      if (prev !== null) {
        html += ' · 上周 ' + prev + '%';
        const diff = cur - prev;
        if (diff >= 1) html += ' <b class="wk-up">↑</b>';
        else if (diff <= -1) html += ' <b class="wk-dn">↓</b>';
      }
      badge.innerHTML = html;
    })
    .catch(function(){ /* 静默：徽章保留主链已画的 done/total 口径 */ });
}

/* 热力图格子状态判定（最近 7 天与月报下钻共用，2026-11-06 抽出）。
   返回 {cls, mark, tip}：live 实时合并只对「今天的行」生效，历史月不受影响。 */
function hmCellState(c, row, lv){
  let cls = 'na', mark = '', tip;
  if (lv && lv.finished != null) {
    cls = lv.finished ? 'ok' : 'na wait';
    mark = lv.finished ? '✓' : '⋯';
    tip = row.label + ' · ' + (lv.finished ? '已完成（实时）' : '进行中（今日未完成）');
  } else if (c && c.known) {
    cls = c.finished ? 'ok' : 'err';
    mark = c.finished ? '✓' : '✗';
    tip = row.label + ' · ' + (c.finished ? '已完成'
        : '未完成 ' + (c.unfinished_tasks || 0) + ' 项');
  } else if (row.is_today) {
    /* 今日列三态（P2）：检查失败/快照过期不再伪装成「等待巡检」 */
    if (c && (c.checks || 0) > 0 && c.err) {
      cls = 'na';
      mark = '✗';
      tip = row.label + ' · 检查失败：' + c.err;
    } else if (c && (c.checks || 0) > 0 && (c.stale || c.noacc)) {
      cls = 'na';
      mark = '⋯';
      tip = row.label + ' · ' + (c.stale || '账号下未创建角色');
    } else {
      cls = 'na wait';
      mark = '⋯';
      tip = row.label + ' · 等待今日巡检';
    }
  } else if (c && (c.checks || 0) > 0 && c.err) {
    tip = row.label + ' · 检查失败：' + c.err;
  } else {
    tip = row.label + ' · 无数据';
  }
  return { cls: cls, mark: mark, tip: tip };
}

function renderHistory(d){
  d = d || {};
  lastHistory = d;
  renderWeeklyCard(d);   // 顶部本周汇总徽章初值（百分比随后由 loadWeekTrend 覆盖）
  const monthBadge = document.getElementById('h-month');
  if (monthBadge) monthBadge.textContent = d.month ? (d.month + ' 本月') : '-';

  if (!d.has_data) {
    /* 没有历史数据时也要把界面画出来：列 = 最近 7 天，行 = 已启用游戏，格子全灰；
       日常概览同样画满每款启用游戏的迷你卡（今日状态显示"今日无数据"）——
       用户要看的是"界面长什么样、缺的只是数据"，不是一块空白。 */
    if ((d.tracked || []).length && (d.days || []).length) {
      const statsBox = document.getElementById('h-stats');
      if (statsBox) renderOverview();
      renderHeatmap(d);
      const box = document.getElementById('h-table');
      if (box) {
        box.insertAdjacentHTML('beforeend',
          '<div class="hint">暂无历史记录，下一次定时检查写入后会自动填上。</div>');
      }
      return;
    }
    renderHistoryEmpty('暂无历史记录，等待下一次定时检查写入。');
    return;
  }
  // 合并概览：游戏卡 + 自定义卡（renderOverview 自带 null-safe，含无游戏但有自定义卡的情形）
  renderOverview();
  renderHeatmap(d);
}

function gameIconHtml(gid, cls){
  const klass = cls || 'gcard-ico';
  const base = GAME_ICON[gid];
  if (!base) {
    return '<span class="' + klass + ' ph">' + escHtml(String(gid).slice(0, 1).toUpperCase()) + '</span>';
  }
  const v = ICON_STAMP.indexOf('__') === 0 ? '' : '?v=' + ICON_STAMP;
  return '<img class="' + klass + '" width="40" height="40" alt="" src="' + base + '.png' + v +
         '" srcset="' + base + '@2x.png' + v + ' 2x">';
}

function todayCellFor(d, gid){
  const days = (d && d.days) || [];
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].is_today) return (days[i].games || {})[gid] || null;
  }
  return null;
}

function gameCardHtml(g){
  const gid = g.game;
  const today = todayCellFor(lastHistory, gid);
  const live = (window.__liveMap || {})[gid];
  const raw = (window.__liveAll || []).filter(function(x){
    return x && x.game === gid && x.placeholder !== true;
  })[0];

  /* 今日状态（一眼层）：今天要不要动手。
     优先级：查询失败（红，需要行动）> 待上线更新/未创建角色（灰，非失败）
             > 实时判定 > 巡检历史 > 无数据。
     彩色徽章只给异常，已完成/待更新/无数据一律灰字（项目色彩纪律）。 */
  let badge, why = '';
  if (raw && raw.ok === false) {
    badge = '<span class="badge err">查询失败</span>';
    why = String(raw.error || '查询失败');
  } else if (raw && raw.stale) {
    badge = '<span class="dim">待上线更新</span>';
    why = String(raw.stale);
  } else if (raw && raw.no_account) {
    badge = '<span class="dim">未创建角色</span>';
    why = String(raw.no_account);
  } else if (live && (live.tasks || []).length) {
    badge = '';   /* 日常进度条本身即表达（2026-11-09 用户裁决） */
  } else if (!today || !today.known) {
    badge = '<span class="dim">今日无数据</span>';
  } else if (today.finished) {
    badge = '<span class="dim">✔ 今日已完成</span>';
  } else {
    badge = '<span class="badge warn">未完成 ' + (today.unfinished_tasks || 0) + ' 项</span>';
  }

  /* 日常进度（一眼层，2026-11-09 用户裁决二轮）：与体力条同形态——
     每任务一行进度条（名称 + 条 + N/N）；未解锁/风控显示原因文案 */
  let daily;
  if (raw && raw.stale) {
    daily = '<div class="gcard-daily"><span class="dim">' + escHtml(raw.stale) + '</span></div>';
  } else if (live && (live.tasks || []).length) {
    daily = (live.tasks || []).map(function(t){
      const hit = /(\d+)\s*\/\s*(\d+)/.exec(t.progress || '');
      const nCur = hit ? parseInt(hit[1], 10) : (t.done ? 1 : 0);
      const nMax = hit ? parseInt(hit[2], 10) : (t.done ? 1 : 0);
      let pct, txt;
      if (hit) {
        txt = nCur + '/' + nMax;
        pct = nMax > 0 ? Math.min(100, Math.round(nCur * 100 / nMax)) : 100;
      } else {
        txt = t.done ? '✓' : '✗';
        pct = t.done ? 100 : 0;
      }
      /* 做完了 = 绿色（用户 2026-11-09 要求）；没做完但进度高 = 橙色催一下。
         两者语义相反，不能共用 .hot——体力条上的 hot 是「要溢出了，快处理」，
         日常做完是「今天不用再管了」的达成状态。
         0/0 表示没有可判定的任务，既不算完成也不该告警，保持中性。 */
      const hasTarget = nMax > 0;
      const isDone = hasTarget && nCur >= nMax;
      const cls = isDone ? 'ok' : (hasTarget && pct >= 85 ? 'hot' : '');
      return '<div class="gcard-task"><span class="dim">' + escHtml(t.name) + '</span>' +
        '<span class="sbar"><i class="' + cls +
        '" style="width:' + pct + '%"></i></span>' +
        '<span class="mono">' + txt + '</span></div>';
    }).join('');
  } else if (raw && raw.no_account) {
    daily = '<div class="gcard-daily"><span class="dim">' + escHtml(raw.no_account) + '</span></div>';
  } else if ((window.__accounts || {})[gid] &&
             window.__accounts[gid].has_credential === false) {
    /* 未绑定兜底（2026-11-16）：卡片直接给可点的绑定入口，
       不再让用户自己找路；点击行为走 document 委托（见 a[data-bind]） */
    daily = '<div class="gcard-daily"><span class="dim">还没绑定账号</span> ' +
      '<a class="link" data-bind="' + escHtml(gid) + '" href="javascript:void(0)">去绑定 →</a></div>';
  } else {
    daily = '<div class="gcard-daily"><span class="dim">今日无日常判定数据</span></div>';
  }

  /* 回顾信息（悬浮层）：上次检查｜本月统计。
     2026-11-23 用户裁决：日常进度（任务明细的数值）与卡片上的进度条完全
     重复，悬停不再重复显示——live.tasks 明细分支删除；失败原因（why）与
     历史未完成计数保留（进度条表达不了的信息）。taskTip 可能为空，组装
     时过滤空段避免「｜｜」双分隔符。 */
  let taskTip;
  if (why) {
    taskTip = why;                       // 失败/待更新/未建号的原因（长文只进 tip）
  } else if (today && today.known) {
    taskTip = today.finished ? '今日已完成'
      : '无实时明细 · 历史未完成 ' + (today.unfinished_tasks || 0) + ' 项';
  } else {
    taskTip = '';
  }
  const missed = Number(g.month_missed || 0);
  const tipParts = ['上次检查 ' + (today && today.last ? shortStamp(today.last) : '—')];
  if (taskTip) tipParts.push(taskTip);
  tipParts.push('本月完成 ' + Number(g.month_done || 0) + ' 天' + (missed > 0 ? ' · 漏 ' + missed : ''));
  const tip = tipParts.join(' ｜ ');

  /* 连续天数保护话术：streak > 0 且今天还没做完时，用损失厌恶框架提醒
     「别断」——琥珀不用红（对比是信息不是告警，色彩纪律） */
  /* 今天别断只在 18 点后出现（2026-11-09 用户裁决）：早上刚刷新一天还长，
     催了也没意义 */
  const streakAtRisk = Number(g.streak || 0) > 0 &&
    ((live && live.finished === false) || (today && today.known && !today.finished)) &&
    new Date().getHours() >= 18;

  return '<div class="card gcard" style="--gc:' + gameDotColor(gid) + '" data-sort-id="' + escHtml(gid) + '" data-tip="' + escHtml(tip) + '">' +
    '<div class="gcard-head">' + gameIconHtml(gid) +
      '<div class="gcard-name"><b>' + escHtml(gameBaseName(g)) + '</b></div>' +
      '<span class="gcard-today" style="flex:none">' + badge + '</span>' +
      '<div class="gcard-streak"><b class="value">' + Number(g.streak || 0) + '</b><small>连续天数' +
        (streakAtRisk ? ' · <span style="color:var(--warn)">今天别断</span>' : '') + '</small></div>' +
    '</div>' +
    daily +
    '</div>';
}

/* GitHub 式热力图：行 = 游戏，列 = 日期；绿=完成 红=未完成 灰=无数据 */
function renderHeatmap(d){
  const box = document.getElementById('h-table');
  if (!box) return;
  const days = d.days || [];
  const tracked = d.tracked || [];
  if (!tracked.length && !(d.manual || []).length) {
    box.innerHTML = '<div class="emptybox">没有启用任何游戏账号。</div>';
    return;
  }
  const nameOf = {};
  (d.games || []).forEach(function(g){ nameOf[g.game] = g.game_name || g.game; });
  const manualRows = d.manual || [];

  let html = '<div class="hm-scroll"><div class="heatmap">';
  html += '<div class="hm-row hm-head"><div class="hm-label"></div>' +
    days.map(function(row){
      return '<div class="hm-cell' + (row.is_today ? ' today' : '') + '">' +
        escHtml(String(row.label || '').replace(/^\d{4}-/, '')) + '</div>';
    }).join('') + '</div>';

  tracked.forEach(function(gid){
    html += '<div class="hm-row"><div class="hm-label">' +
      '<span class="gdot" style="background:' + gameDotColor(gid) + '"></span>' +
      escHtml(gameBaseName({ game: gid, game_name: nameOf[gid] })) + '</div>';
    days.forEach(function(row){
      const c = (row.games || {})[gid];
      /* 今日列合并实时查询（与游戏卡/KPI 同一「live 说了算」纪律）：
         live 报告已完成 → 今日格立即变绿，不等下一轮巡检；
         live 未覆盖/未完成 → 维持巡检事实或"等待中"，绝不提前画红叉 */
      /* 补录覆盖优先于 live（2026-11-14 用户裁决：报表全行可长按修正）——
         手动标记过的格以账本为准，不被实时查询打回 */
      const lv = (row.is_today && window.__liveMap && !(c && c.manual))
        ? window.__liveMap[gid] : null;
      const st = hmCellState(c, row, lv);
      const manual = !!(c && c.manual);
      const tip2 = '长按补录/撤销｜' + (manual ? (st.mark === '✓' ? '已补录' : '已标记未完成')
        : st.tip);
      html += '<div class="hm-cell ' + st.cls + (row.is_today ? ' today' : '') +
        ' editable" data-game="' + escHtml(gid) + '" data-dl-name="' +
        escHtml(nameOf[gid] || gid) + '" data-dl-date="' + escHtml(row.date) +
        '" data-dl-state="' + (st.mark === '✓' ? 'ok' : 'na') + '"' +
        (manual ? ' data-manual="1"' : '') +
        '" title="' + escHtml(tip2) + '">' + st.mark + '</div>';
    });
    html += '</div>';
  });

  /* 自定义日常行（2026-11-14 用户裁决）：state 由后端单源算好——
     ok ✓ / miss ✗ / na ⋯（非计划日、开始记录前、今日等待打卡） */
  manualRows.forEach(function(m){
    /* 行标签只留名字（2026-11-18 用户裁决）：长按补录是全行能力，不缀在
       手动行标题后误导成手动项专属——发现性交给悬浮 title + 首次 toast */
    html += '<div class="hm-row"><div class="hm-label">' +
      '<span class="gdot" style="background:var(--brand)"></span>' +
      escHtml(m.name) + '</div>';
    (m.days || []).forEach(function(cell, i){
      /* 非计划日整格不渲染（2026-11-14 用户裁决：还没到星期四就不显示，
         与概览卡同口径）——visibility:hidden 保列对齐但不画任何东西 */
      if (cell.state === 'na' && cell.tip === '非计划日') {
        html += '<div class="hm-cell blank"></div>';
        return;
      }
      const cls = cell.state === 'ok' ? ' ok' : cell.state === 'miss' ? ' err' : ' na';
      const mark = cell.state === 'ok' ? '✓' : cell.state === 'miss' ? '✗' : '⋯';
      const today = !!(days[i] && days[i].is_today);
      /* 可补录：过去的计划日（✓撤销/✗补录）+ 今天（等同打卡键）；
         开始记录前不可改（tip 已说明原因） */
      const editable = cell.state === 'ok' || cell.state === 'miss' || today;
      const tipBase = cell.tip || (cell.state === 'ok' ? '已打卡'
                      : cell.state === 'miss' ? '漏打' : '等待打卡');
      const tip = editable ? ('长按补录/撤销｜' + tipBase) : tipBase;
      html += '<div class="hm-cell ' + cls + (today ? ' today' : '') +
        (editable ? ' editable' : '') +
        '" data-dl-id="' + escHtml(m.id) + '" data-dl-name="' + escHtml(m.name) +
        '" data-dl-date="' + escHtml(cell.date) + '" data-dl-state="' + cell.state +
        '" title="' + escHtml(tip) + '">' + mark + '</div>';
    });
    html += '</div>';
  });

  html += '</div></div>' +
    '<div class="hm-legend">' +
    '<span class="hm-cell ok">✓</span>完成' +
    '<span class="hm-cell err">✗</span>未完成' +
    '<span class="hm-cell na">⋯</span>等待中/无数据' +
    '</div>';
  box.innerHTML = html;
  /* 发现性（2026-11-14 用户裁决：长按入口不可见）：首次见到可补录格时
     页内提示一次，localStorage 持久化「不再显示」 */
  if ((d.manual || []).some(function(m) {
        return (m.days || []).some(function(c) {
          return c.state === 'ok' || c.state === 'miss'; });
      }) && !localStorage.getItem('rl-dlfix-hint')) {
    localStorage.setItem('rl-dlfix-hint', '1');
    toast('提示：长按报表里的格子，可补录/撤销打卡记录');
  }
  flashCard(document.getElementById('act-list') ? document.getElementById('act-list').closest('.card') : null);
}

/* silent=true：静默轮询用——不显示 KPI 转圈、数据指纹未变则不重绘 */
function loadHistory(silent){
  if (!silent) kpiBusy(true);
  return fetch('/api/history?days=7')
    .then(function(r){
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function(d){
      try {
        cacheSet('history', d);   // 落缓存，下次秒开
        /* 指纹去重：静默轮询时数据没变就不重绘——
           否则每 30 秒冲掉滚动位置与 hover 态（2026-11-16） */
        const sig = historyDataSig(d);
        const unchanged = silent && sig === historySig;
        historySig = sig;
        if (!unchanged) {
          renderHistory(d);
          renderKpiToday(d);
        }
        loadWeekTrend();          // 周对比徽章旁路：独立 fetch，失败不影响主链
        /* 报表刷新时顺带更新月报——两个视图读同一份 history，
           用户点了刷新就该看到全部同步，而不是只更新一半。 */
        const mmask = document.getElementById('month-modal');
        if (mmask && !mmask.hidden) loadMonthGrid(monthView, true);
      } catch (e) {
        console.error('渲染历史报表失败', e);
        renderHistoryEmpty('报表渲染出错，请点「刷新」重试。');
      }
    })
    .catch(function(err){
      console.error('读取历史记录失败', err);
      /* 有缓存时静默失败：上次的数据还在页面上，不打断用户 */
      if (!lastHistory) {
        renderHistoryEmpty('暂无历史记录，等待下一次定时检查写入。',
                           err && err.message ? '（' + err.message + '）' : '');
      }
    })
    .then(function(){ if (!silent) kpiBusy(false); });
}

/* history 数据指纹（静默轮询去重用）：只看"是否真的变了"——
   今日各游戏的 known/last/checks/finished 与月度统计 */
let historySig = '';
function historyDataSig(d){
  const parts = [];
  const days = (d && d.days) || [];
  const row = days.filter(function(x){ return x.is_today; })[0];
  if (row) {
    const gs = row.games || {};
    Object.keys(gs).sort().forEach(function(k){
      const c = gs[k] || {};
      parts.push(k + ':' + (c.known ? 1 : 0) + (c.finished ? 1 : 0) +
                (c.checks || 0) + '@' + (c.last || ''));
    });
  }
  (d && d.games || []).forEach(function(g){
    parts.push(g.game + '=' + (g.month_done || 0) + '/' + (g.month_missed || 0));
  });
  const mt = (d && d.manual_today) || {};
  parts.push('m:' + (mt.planned || 0) + '/' + (mt.done || 0));
  return parts.join(';');
}

/* 报表页静默轮询（2026-11-16）：daemon 在页面常驻期间跑完一轮巡检后，
   「上次检查」必须自己跟上，不能等用户切页或手动刷新。
   只在 history 页签活跃时跑，切走即停；document.hidden 跳过；
   30 秒与月报同节奏。 */
let historyTimer = null;
function startHistoryPoll(){
  stopHistoryPoll();
  historyTimer = setInterval(function(){
    if (document.hidden) return;                 // 窗口最小化/切走不刷
    if (!document.getElementById('tab-history') ||
        !document.getElementById('tab-history').classList.contains('on')) {
      stopHistoryPoll(); return;                 // 已切走，停表
    }
    loadHistory(true);                           // silent：不闪转圈、指纹去重不重绘
  }, 30000);
}
function stopHistoryPoll(){
  if (historyTimer) { clearInterval(historyTimer); historyTimer = null; }
}

/* 报表页刷新已合并：概览卡的旧「刷新」按钮（2026-11-01 减法裁决移除）与本按钮
   功能九成重叠，现只保留本周卡这一个入口，行为 = 实时查询（写历史）→ 重拉报表。
   失败静默保留旧数据，与 loadHistory 同一口径 */
document.getElementById('btn-hist-refresh').addEventListener('click', function(){
  const btn = this;
  if (!btn || btn.disabled) return;              // 防连点
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
  Promise.resolve(loadLive(true))                // 实时查询（写历史）→ 再拉报表
    .then(function(){ return loadHistory(); })
    .catch(function(err){ console.error('刷新报表失败', err); })
    .then(function(){ btn.disabled = false; btn.textContent = '刷新'; });
});

/* 日常概览卡的刷新（2026-11-06）：只重拉报表并重绘本卡，不触发游戏查询。
   2026-11-09 用户裁决：刷新不查询就是假刷新——概览刷新与信息查询页
   同款 loadLive(true) 真查一遍（写历史、受风控冷却保护），完成后把
   报表一起重绘。查询耗时约 5~15 秒，转圈反馈。 */
document.getElementById('btn-stats-refresh').addEventListener('click', function(){
  const btn = this;
  if (!btn || btn.disabled) return;              // 防连点
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
  loadLive(true)
    .then(function(){ return loadHistory(); })
    .catch(function(err){
      console.error('刷新日常概览失败', err);
      toast('刷新失败：' + ((err && err.message) || '无法连接本地服务'), true);
    })
    .then(function(){ btn.disabled = false; btn.textContent = '刷新'; });
});

/* 立即巡检（2026-11-05 P2）：让 daemon 跑一轮并写历史，绑号当天不用等到
   明天第一个时间点才见报表。成功后 12 秒自动重拉一次报表（daemon 0.5s 内
   响应 .run_now 标记，一轮并行查询约 6-15s）。 */
/* 块B（2026-11-24）：点导出先弹原生「选择文件夹」，选完才导出到该目录。
   记住上次目录到 localStorage（回车即沿用）；取消则静默返回，不导出不报错。 */
const DIAG_LAST_DIR_KEY = 'rl-diag-last-dir';
async function pickDiagFolderAndExport(btn){
  if (!btn || btn.disabled) return;
  let last = '';
  try { last = localStorage.getItem(DIAG_LAST_DIR_KEY) || ''; } catch (e) { last = ''; }
  const d = await postJSON('/api/diag/pick-folder', { initial_dir: last });
  if (!d || !d.ok || !d.dir) return;              // 取消：什么都不做
  try { localStorage.setItem(DIAG_LAST_DIR_KEY, d.dir); } catch (e) { /* 存储不可用不影响导出 */ }
  return exportDiagnostics(btn, d.dir);
}

/* 诊断包导出（#3）：控制台守护卡与杀软自检卡共用同一条链路 */
async function exportDiagnostics(btn, dir){
  if (!btn || btn.disabled) return;              // 防连点
  const label = btn.dataset.label || '诊断包';
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
  try {
    // 块B：带 dir 走 POST 导出到用户所选目录；否则保持原 GET 行为
    const res = dir
      ? await postJSON('/api/diag_export_ex', { dir: dir })
      : await fetch('/api/diag_export').then(function(r){ return r.json(); });
    btn.disabled = false; btn.textContent = label;
    if (res && res.ok) {
      const n = (res.files && res.files.length) || 0;
      toast('诊断包已导出（' + n + ' 个文件）');
      // 真实落点由后端 path 给出：桌面不存在时会回退 diagnostics 目录，
      // 写死「桌面」会骗人（2026-11-24 块A）。路径放只读框，可选中复制。
      const pathBox = document.getElementById('diag-result-path');
      const row = document.getElementById('diag-result-row');
      if (pathBox) pathBox.value = res.path || '';
      if (row) row.hidden = false;
      if (res.empty && res.empty.length) {
        toast('注意：部分文件为空 — ' + res.empty.join('、'));
      }
    } else {
      toast((res && res.message) || '诊断包导出失败');
    }
  } catch (err) {
    btn.disabled = false; btn.textContent = label;
    console.error('诊断包导出失败', err);
    toast('诊断包导出失败：' + err);
  }
}

const logDiagBtn = document.getElementById('btn-log-diag');
if (logDiagBtn) logDiagBtn.addEventListener('click', function(){ pickDiagFolderAndExport(this); });

/* 块A（2026-11-24）：打开刚导出的诊断包所在文件夹。
   path 从只读结果行读，后端 _diag_reveal_target 会再校验一遍（双保险）。 */
const diagOpenBtn = document.getElementById('btn-diag-open-folder');
if (diagOpenBtn) diagOpenBtn.addEventListener('click', function(){
  const box = document.getElementById('diag-result-path');
  const p = box ? box.value : '';
  if (!p) { toast('还没有导出诊断包', true); return; }
  postJSON('/api/diag/open-folder', { path: p })
    .then(function(d){
      if (!d || !d.ok) toast((d && d.error) || '打开文件夹失败', true);
    })
    .catch(function(){ toastConn('无法连接本地服务'); });
});

/* 杀软拦截自检（#4）：状态驱动渲染——健康=一行绿字，其余信息只在
   疑似/被拦时出现（减法收尾：没必要的东西不占健康态的版面） */
function renderAv(d){
  const v = document.getElementById('av-verdict');
  if (!v) return;
  const extra = document.getElementById('av-extra');
  const det = document.getElementById('av-detail');
  const sha = document.getElementById('av-sha');
  const t = new Date();
  const hh = String(t.getHours()).padStart(2, '0') + ':' +
             String(t.getMinutes()).padStart(2, '0');
  v.className = 'av-verdict ' + (d.verdict || 'clear');
  if (d.verdict === 'blocked') {
    v.textContent = d.message || '疑似被杀软拦截';
    if (extra) extra.hidden = false;
    const lines = [];
    if (d.missing && d.missing.length) lines.push('缺失文件：' + d.missing.join('、'));
    if (d.defender_hits && d.defender_hits.length) {
      lines.push('Defender 检测命中：' + d.defender_hits.join('；'));
    }
    if (det) det.innerHTML = lines.map(function(s){ return '<div>· ' + escHtml(s) + '</div>'; }).join('');
    if (sha && d.sha256) sha.value = d.sha256;
    setSum('av', '疑似被拦截', '杀软自检');
  } else if (d.verdict === 'suspect') {
    v.textContent = d.message || '';
    if (extra) extra.hidden = false;
    if (det) det.innerHTML = '<div>· 守护进程：' + (d.daemon_running ? '运行中' : '未运行') + '</div>';
    if (sha && d.sha256) sha.value = d.sha256;
    setSum('av', '疑似（文件都在）', '杀软自检');
  } else {
    v.textContent = '✅ 未发现拦截迹象（' + hh + ' 自检）';
    if (extra) extra.hidden = true;
    if (det) det.innerHTML = '';
    setSum('av', '未见拦截', '杀软自检');
  }
}

async function runAvCheck(){
  const v = document.getElementById('av-verdict');
  if (v) { v.className = 'av-verdict'; v.textContent = '自检中…（查询 Defender 记录约需数秒）'; }
  try {
    const d = await fetch('/api/av_check').then(function(r){ return r.json(); });
    renderAv(d);
  } catch (err) {
    if (v) { v.className = 'av-verdict blocked'; v.textContent = '自检失败：' + err; }
  }
}

document.getElementById('btn-av-check').addEventListener('click', runAvCheck);
const accAvEl = document.getElementById('acc-av');
if (accAvEl) {
  accAvEl.addEventListener('toggle', function(){
    if (accAvEl.open && !accAvEl.dataset.avRan) {   // 首次展开自动查一次（dataset 闸门防叠加）
      accAvEl.dataset.avRan = '1';
      runAvCheck();
    }
  });
}
const avDiagBtn = document.getElementById('btn-av-diag');
if (avDiagBtn) avDiagBtn.addEventListener('click', function(){ pickDiagFolderAndExport(this); });

document.getElementById('btn-run-now').addEventListener('click', function(){
  const btn = this;
  if (!btn || btn.disabled) return;              // 防连点
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
  fetch('/api/daemon/run-now', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
    .then(function(r){ return r.json(); })
    .then(function(res){
      btn.disabled = false; btn.textContent = '立即巡检';
      if (res && res.ok) {
        /* 2026-11-16：k-next-sub 卡已删，反馈改走全局 toast（文案不变） */
        toast('已触发巡检，约十几秒后自动更新报表');
        setTimeout(function(){
          Promise.resolve(loadHistory()).catch(function(){});
        }, 12000);
      } else {
        toast((res && res.message) || '触发失败，请查看运行日志', true);
      }
    })
    .catch(function(err){
      btn.disabled = false; btn.textContent = '立即巡检';
      console.error('立即巡检失败', err);
      toast('触发失败：' + err, true);
    });
});

/* ========================= 月报下钻（2026-11-06，抽屉选单版） ========================= */
/* 徽章/每月报表按钮点击 → 整月月历弹窗。视图单一入口 = 抽屉按钮：
   按钮上显示当前视图名（总表 / 游戏名），点开下拉选单（总表 + 各游戏），
   选中谁渲染谁；旁边小三角 ◀（收纳）/ ▼（展开）跟随状态。
   总表 = GitHub 贡献图范式（深浅 = 当日完成委托的游戏数）；
   游戏视图 = 该游戏整月历（固定色 ✓绿/✗红/⋯灰）。
   格子悬浮复用 data-tip；hmCellState 供两视图共用。 */
let monthView = null;                          // 当前查看的月份（YYYY-MM）
let monthNav = { prev: null, next: null };
let monthGame = null;                          // null = 总表；否则 = 游戏 id
let monthMenuOpen = false;
let monthTimer = null;                         // 弹窗打开期间的自动刷新定时器
let monthSig = '';                             // 上次渲染的数据指纹，无变化则不重绘
const MONTH_REFRESH_MS = 30000;                 // 与 loadToasts / loadConsoleLast 同节奏

function monthGameMark(c, row){
  if (c.future) return '';
  if (c.known) return c.finished ? '✓' : '✗';
  if ((c.checks || 0) > 0 && c.err) return '失败';
  if ((c.checks || 0) > 0 && (c.stale || c.noacc)) return '无数据';
  return '⋯';
}

function openMonthModal(){
  const mask = document.getElementById('month-modal');
  if (!mask) return;
  mask.hidden = false;
  if (!monthView) {
    const n = new Date();   // 月报视图按自然月（month_grid 同口径）
    monthView = n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0');
  }
  loadMonthGrid(monthView);
  startMonthTimer();
}

function closeMonthModal(){
  const mask = document.getElementById('month-modal');
  if (mask) mask.hidden = true;
  stopMonthTimer();
  closeMonthMenu();
}

/* 弹窗开着的时候数据会变（巡检随时写 history），必须自己跟上——
   否则「当日完成」永远停在打开弹窗那一刻，得关掉重开才更新。
   只在弹窗可见时轮询，关掉即停，不占资源。 */
function startMonthTimer(){
  stopMonthTimer();
  monthTimer = setInterval(function(){
    const mask = document.getElementById('month-modal');
    if (!mask || mask.hidden) { stopMonthTimer(); return; }
    if (document.hidden) return;          // 窗口最小化/切走时不刷
    loadMonthGrid(monthView, true);       // silent：不闪「读取中」
  }, MONTH_REFRESH_MS);
}

function stopMonthTimer(){
  if (monthTimer) { clearInterval(monthTimer); monthTimer = null; }
}

function closeMonthMenu(){
  monthMenuOpen = false;
  const menu = document.getElementById('month-drawer-menu');
  if (menu) menu.hidden = true;
  const arrow = document.getElementById('month-arrow');
  if (arrow) arrow.classList.remove('open');
}

function toggleMonthMenu(){
  monthMenuOpen = !monthMenuOpen;
  const menu = document.getElementById('month-drawer-menu');
  if (menu) menu.hidden = !monthMenuOpen;
  const arrow = document.getElementById('month-arrow');
  if (arrow) arrow.classList.toggle('open', monthMenuOpen);
}

function monthViewLabel(){
  if (monthGame) {
    const g = ((window.__lastMonth && window.__lastMonth.games) || [])
      .filter(function(x){ return x.game === monthGame; })[0];
    return g ? g.game_name : monthGame;
  }
  return '总表';
}

function loadMonthGrid(month, silent){
  const body = document.getElementById('month-body');
  if (!body) return;
  if (!silent) body.innerHTML = '<div class="emptybox">读取中…</div>';
  if (!silent) closeMonthMenu();
  fetch('/api/history?month=' + encodeURIComponent(month || ''), { cache: 'no-store' })
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (!d || d.ok === false) {
        if (!silent) body.innerHTML = '<div class="emptybox">' +
          escHtml((d && d.message) || '读取失败') + '</div>';
        return;
      }
      monthView = d.month;
      monthNav = { prev: d.prev || null, next: d.next || null };
      window.__lastMonth = d;
      /* 自动刷新：数据没变就不重绘（重绘会把用户滚动位置与
         悬浮细节冲掉，白白打断浏览）。只看「日期+每游戏完成态」。 */
      const sig = monthDataSig(d);
      if (silent && sig === monthSig) return;
      monthSig = sig;
      renderMonthModal(d);
    })
    .catch(function(e){
      if (!silent) body.innerHTML = '<div class="emptybox">读取失败：' + escHtml(String(e)) + '</div>';
    });
}

/* 渲染相关指纹：日期集合 + 每格每游戏的 finished/known/checks。
   不含统计数与 label——那些由前者推导，变了必然一起变。 */
function monthDataSig(d){
  const parts = [];
  (d.days || []).forEach(function(row){
    const cells = [];
    const gs = row.games || {};
    Object.keys(gs).sort().forEach(function(k){
      const c = gs[k] || {};
      cells.push(k + ':' + (c.finished ? 1 : 0) + (c.known ? 1 : 0) + (c.checks || 0));
    });
    parts.push(row.date + '|' + (row.future ? 'F' : '') + '|' + cells.join(','));
  });
  (d.games || []).forEach(function(g){ parts.push(g.game + '=' + g.done + '/' + g.missed); });
  return parts.join(';');
}

/* #11 月报格子数字：只数真游戏（排除 cd: 伪游戏），显示即实际 */
function monthDone(games, dayGames){
  let done = 0, total = 0;
  (games || []).forEach(function(g){
    if (String(g.game).indexOf('cd:') === 0) return;
    total += 1;
    const c = (dayGames || {})[g.game] || {};
    if (c.known && c.finished) done += 1;
  });
  return { done: done, total: total };
}

function renderMonthModal(d){
  document.getElementById('month-title').textContent = d.label + ' · 月报';
  document.getElementById('month-prev').disabled = !d.prev;
  document.getElementById('month-next').disabled = !d.next;
  /* 抽屉按钮：显示当前视图名 + 三角朝向（▼ 展开 / ◀ 收纳） */
  document.getElementById('month-view-label').textContent = monthViewLabel();
  document.getElementById('month-arrow').classList.toggle('open', monthMenuOpen);
  /* 选单内容：总表 + 各游戏（当前视图高亮） */
  const menuEl = document.getElementById('month-drawer-menu');
  if (menuEl) menuEl.innerHTML =
    '<button type="button" data-view="heat"' + (monthGame ? '' : ' class="cur"') +
    '>总表</button>' +
    d.games.map(function(g){
      return '<button type="button" data-game="' + escHtml(g.game) + '"' +
        (g.game === monthGame ? ' class="cur"' : '') + '>' +
        '<span class="gdot" style="background:' + gameDotColor(g.game) + '"></span>' +
        escHtml(g.game_name) + '</button>';
    }).join('');

  const statLines = d.games.map(function(g){
    let t = escHtml(g.game_name) + ' 完成 ' + g.done + ' 天';
    if (g.missed > 0) t += ' · 漏 ' + g.missed;
    if (g.nodata > 0) t += ' · 查无数据 ' + g.nodata;
    return '· ' + t;
  }).join('<br>');
  const legend = '<div class="hm-legend">' +
    '<span class="hm-cell ok">✓</span>完成' +
    '<span class="hm-cell err">✗</span>未完成' +
    '<span class="hm-cell na">⋯</span>等待中/无数据' +
    '</div>';

  let body;
  if (monthGame) {
    /* 单游戏：该游戏整月历——固定颜色（✓绿/✗红/⋯灰），日数字 + 悬浮明细 */
    const cur = d.games.filter(function(g){ return g.game === monthGame; })[0] || d.games[0];
    let html = '<div class="mc-grid">';
    const wdMap = { '周一': 0, '周二': 1, '周三': 2, '周四': 3, '周五': 4, '周六': 5, '周日': 6 };
    const lead = wdMap[d.days[0].weekday] || 0;
    for (let i = 0; i < lead; i++) html += '<div class="mc-day blank"></div>';
    d.days.forEach(function(row){
      if (row.future) {
        html += '<div class="mc-day future" title="还没到"></div>';
        return;
      }
      const c = (row.games || {})[cur.game] || {};
      const mk = monthGameMark(c, row);
      const cls = mk === '✓' ? ' done' : mk === '✗' ? ' miss' : '';
      const isManual = cur.game.indexOf('cd:') === 0;
      const editable = !row.future && !!(row.games || {})[cur.game];
      const stateAttr = cls === 'done' ? 'ok' : cls === 'miss' ? 'miss' : 'na';
      const gameAttrs = isManual
        ? '" data-dl-id="' + escHtml(cur.game.slice(3)) + '" data-dl-name="' + escHtml(cur.game_name)
        : '" data-game="' + escHtml(cur.game) + '" data-dl-name="' + escHtml(cur.game_name) +
          (c.manual ? '" data-manual="1' : '');
      /* 2026-11-26 用户裁决：单游戏月报删掉「悬停后显示的信息」（data-tip），
         但保留网格本身的悬停变化效果（editable 的缩放/圆角）。长按补录不变。 */
      html += '<div class="mc-day g' + cls + (row.is_today ? ' today' : '') +
        (editable ? ' editable' : '') +
        (editable ? gameAttrs + '" data-dl-date="' + escHtml(row.date) + '" data-dl-state="' + stateAttr : '') +
        '"><span>' + Number(String(row.date).slice(-2)) + '</span></div>';
    });
    for (let i = lead + d.days.length; i % 7 !== 0; i++) html += '<div class="mc-day blank"></div>';
    html += '</div>';
    const sum = '当月：完成 ' + cur.done + ' 天' +
      (cur.missed > 0 ? ' · 漏 ' + cur.missed : '') +
      (cur.nodata > 0 ? ' · 查无数据 ' + cur.nodata : '');
    body = '<div class="month-scroll">' + html + '</div>' +
      '<div class="month-stats">' + escHtml(sum) + '</div>';
  } else {
    /* 总表：GitHub 贡献图范式（2026-11-27 #11 改为格子写游戏完成数 X/Y，去颜色深浅）。
       显示即实际；自定义提醒不进数字（明细弹窗可看）。 */
    const wdMap = { '周一': 0, '周二': 1, '周三': 2, '周四': 3, '周五': 4, '周六': 5, '周日': 6 };
    const lead = wdMap[d.days[0].weekday] || 0;
    let html = '<div class="mc-grid">';
    ['一', '二', '三', '四', '五', '六', '日'].forEach(function(w){
      html += '<div class="mc-wd">' + w + '</div>';
    });
    for (let i = 0; i < lead; i++) html += '<div class="mc-day blank"></div>';
    d.days.forEach(function(row){
      if (row.future) {
        html += '<div class="mc-day future" title="还没到"></div>';
        return;
      }
      const b = monthDone(d.games, row.games || {});
      const done = b.done, total = b.total;
      const tip = '完成 ' + done + '/' + total + '｜长按补录';
      html += '<div class="mc-day mc-open' + (row.is_today ? ' today' : '') +
        '" data-mc-date="' + escHtml(row.date) +
        '" data-tip="' + escHtml(tip) + '"><span>' + Number(String(row.date).slice(-2)) +
        '</span><em>' + done + '/' + total + '</em></div>';
    });
    for (let i = lead + d.days.length; i % 7 !== 0; i++) html += '<div class="mc-day blank"></div>';
    html += '</div>';
    body = '<div class="month-scroll">' + html + '</div>' +
      '<div class="hint">日期下方数字 = 当天完成的游戏数 / 游戏总数</div>';
  }
  document.getElementById('month-body').innerHTML = body;
}

const hMonthEntry = document.getElementById('h-month-entry');
if (hMonthEntry) {
  hMonthEntry.addEventListener('click', openMonthModal);
}
document.getElementById('month-view-btn').addEventListener('click', function(e){
  e.stopPropagation();   // 防止冒泡到遮罩的空白关闭
  toggleMonthMenu();
});
document.getElementById('month-drawer-menu').addEventListener('click', function(e){
  const b = e.target.closest ? e.target.closest('button[data-view], button[data-game]') : null;
  if (!b) return;
  monthGame = b.dataset.view === 'heat' ? null : (b.dataset.game || null);
  if (window.__lastMonth) renderMonthModal(window.__lastMonth);
  closeMonthMenu();
});
document.addEventListener('click', function(e){
  if (!monthMenuOpen) return;
  const drawer = e.target.closest ? e.target.closest('.month-drawer') : null;
  if (!drawer) closeMonthMenu();   // 点抽屉外任意处收起选单
});
document.getElementById('month-prev').addEventListener('click', function(){
  if (monthNav.prev) loadMonthGrid(monthNav.prev);
});
document.getElementById('month-next').addEventListener('click', function(){
  if (monthNav.next) loadMonthGrid(monthNav.next);
});
document.getElementById('month-close').addEventListener('click', closeMonthModal);
document.getElementById('month-modal').addEventListener('click', function(e){
  if (e.target === this) closeMonthModal();   // 点遮罩空白处关闭
});


/* ========================= 主题（三态：跟随系统 / 深色 / 浅色） ========================= */
/* 默认跟随 Windows 系统深浅；点侧栏底部按钮可强制深色或浅色，选择写进
   localStorage 的 rl-theme，下次启动沿用。
   注意：exe 壳原本在每次文档创建时 removeItem('rl-theme')（为保证页面与壳同口径），
   那句已同步从 shell/MainForm.cs 移除 —— 否则这里存的值每次启动都会被抹掉。
   auto 模式下仍然实时跟随系统；手动模式下系统切换不影响用户的选择。 */
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
const THEME_MODES = ['auto', 'dark', 'light'];
const THEME_META = {
  auto:  ['<svg class="ico"><use href="#i-monitor"/></svg>', '跟随系统'],
  dark:  ['<svg class="ico"><use href="#i-moon"/></svg>', '深色'],
  light: ['<svg class="ico"><use href="#i-sun"/></svg>', '浅色'],
};

function readThemeMode(){
  try {
    const v = localStorage.getItem('rl-theme');
    return THEME_MODES.indexOf(v) >= 0 ? v : 'auto';
  } catch (e) { return 'auto'; }
}

function applyTheme(){
  const mode = readThemeMode();
  const dark = mode === 'auto' ? systemDark.matches : (mode === 'dark');
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = THEME_META[mode] || THEME_META.auto;
  const ico = document.getElementById('theme-ico');
  const txt = document.getElementById('theme-txt');
  const btn = document.getElementById('btn-theme');
  if (ico) ico.innerHTML = meta[0];
  if (txt) txt.textContent = meta[1];
  if (btn) btn.dataset.mode = mode;
}

applyTheme();
if (systemDark.addEventListener) {
  systemDark.addEventListener('change', applyTheme);
}

const themeBtn = document.getElementById('btn-theme');
if (themeBtn) {
  themeBtn.addEventListener('click', function () {
    const cur = themeBtn.dataset.mode || 'auto';
    const next = THEME_MODES[(THEME_MODES.indexOf(cur) + 1) % THEME_MODES.length];
    try { localStorage.setItem('rl-theme', next); } catch (e) {}
    applyTheme();
  });
}

/* 官方交流群：点击复制群号（本地常量，无外链） */
const groupBtn = document.getElementById('btn-official-group');
if (groupBtn) {
  groupBtn.addEventListener('click', function () {
    const num = '1135683779';
    const done = function () { toast('群号已复制：' + num + '（打开 QQ 搜索入群）'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(num).then(done).catch(function () {
        // 本地 HTTP 页面 clipboard API 可能被拒：退回 execCommand
        const ta = document.createElement('textarea');
        ta.value = num; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); done(); }
        catch (e) { toast('复制失败，群号：' + num, true); }
        document.body.removeChild(ta);
      });
    } else {
      toast('官方 QQ 群：' + num, true);
    }
  });
}

/* ========================= 全局 Tooltip ========================= */
const tipBox = document.createElement('div');
tipBox.id = 'tip';
document.body.appendChild(tipBox);

document.addEventListener('mouseover', function(e){
  const el = e.target.closest ? e.target.closest('[data-tip]') : null;
  if (!el) return;
  const text = el.getAttribute('data-tip') || '';
  if (!text) return;
  tipBox.textContent = text;
  tipBox.classList.add('on');          // 先显示才能量出气泡尺寸
  const r = el.getBoundingClientRect();
  const tw = tipBox.offsetWidth, th = tipBox.offsetHeight;
  let x = r.left + r.width / 2 - tw / 2;
  x = Math.max(8, Math.min(x, window.innerWidth - tw - 8));
  let y = r.top - th - 8;              // 默认在图标上方，贴顶时翻到下方
  if (y < 8) y = r.bottom + 8;
  tipBox.style.left = Math.round(x) + 'px';
  tipBox.style.top = Math.round(y) + 'px';
});
document.addEventListener('mouseout', function(e){
  if (e.target.closest && e.target.closest('[data-tip]')) tipBox.classList.remove('on');
});
window.addEventListener('scroll', function(){ tipBox.classList.remove('on'); }, true);

/* ========================= KPI 摘要条 ========================= */
function kpiSet(id, text){
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

/* 紧迫感系统：把 warn/critical 写到 KPI 卡片的 data-urgency 上 */
function setUrgency(id, level){
  const el = document.getElementById(id);
  if (!el) return;
  const card = el.closest('.kpi');
  if (card) card.dataset.urgency = level;
}

/* KPI 收起/展开（2026-11-18 二改·用户裁决）：纯手动、纯文档流——条与按钮
   跟内容一起滚走（与本周汇总/日常概览同滚动逻辑），不再吸顶、不再停留、
   不再随滚动自动收放。原「智能吸顶」机制（sticky+滚动阈值+轮询+fixed
   按钮）整套移除。 */
const kpiBarEl = document.getElementById('kpi-bar');
let kpiCompact = false;

/* 手动收起/展开（唯一入口，2026-11-18 二改）：点击即切态 + 同步
   aria-expanded/文案。无任何滚动联动。 */
const kpiToggle = document.getElementById('kpi-toggle');
if (kpiToggle && kpiBarEl) {
  kpiToggle.addEventListener('click', function(){
    kpiCompact = !kpiCompact;
    kpiBarEl.classList.toggle('compact', kpiCompact);
    kpiToggle.setAttribute('aria-expanded', String(!kpiCompact));
    kpiToggle.textContent = kpiCompact ? '展开' : '收起';
    kpiToggle.setAttribute('data-tip', kpiCompact ? '展开顶部摘要' : '收起顶部摘要');
  });
}

/* 今日完成：巡检历史 + 实时查询合并统计。
   数据源纪律：/api/live 查询成功的游戏以 live 为准（现场状态最权威）；
   live 没查到/查询失败的回落 /api/history 的粘性完成。两路永远不会打架。 */
function renderKpiToday(h){
  const el = document.getElementById('k-today');
  if (!el) return;
  const days = (h && h.days) || [];
  let row = null;
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].is_today) { row = days[i]; break; }
  }
  const tracked = (h && h.tracked) || [];
  const cells = (row && row.games) || {};
  const liveMap = window.__liveMap || {};
  let done = 0, known = 0;
  tracked.forEach(function(gid){
    const lv = liveMap[gid];
    if (lv && lv.finished != null) {      // live 说了算
      known++;
      if (lv.finished) done++;
      return;
    }
    const c = cells[gid];
    if (!c || !c.known) return;           // 两路都没有 → 不计入
    known++;
    if (c.finished) done++;
  });
  let total = tracked.length;
  /* 手动项并入（2026-11-14 用户裁决）：与推送标题同一分数——
     今日计划的手动项恒为已知（打卡账本本地可查），分母必计、分子按已完成 */
  const mt = (h && h.manual_today) || {};
  const manualPlanned = mt.planned || 0;
  if (manualPlanned) {
    total += manualPlanned;
    known += manualPlanned;
    done += (mt.done || 0);
  }
  if (!total) {
    el.textContent = '–';
    el.className = 'kpi-value value';
    setUrgency('k-today', '');
    kpiSet('k-today-sub', '没有启用任何游戏');
    return;
  }
  if (!known) {
    /* 无任何有效数据：不假装进度（0/5 会被读成「玩了但没做」） */
    el.textContent = '–';
    el.className = 'kpi-value value';
    setUrgency('k-today', '');
    /* 三态区分（2026-11-05 P2）：检查过但失败 ≠ 从未检查。
       /api/history 现为 known=false 的格子保留 checks/last 与
       err/stale/noacc 尾巴，这里据此分流 */
    let checkedN = 0, failedN = 0, staleN = 0;
    tracked.forEach(function(gid){
      const c = cells[gid];
      if (c && (c.checks || 0) > 0) {
        checkedN++;
        if (c.err) failedN++;
        else if (c.stale || c.noacc) staleN++;
      }
    });
    if (checkedN === 0) {
      kpiSet('k-today-sub', '今日还没检查过，查询中…');
    } else {
      const parts = [];
      if (failedN) parts.push(failedN + ' 款检查失败');
      if (staleN) parts.push(staleN + ' 款未进游戏/未建号');
      const other = checkedN - failedN - staleN;
      if (other > 0) parts.push(other + ' 款暂无当日数据');
      kpiSet('k-today-sub', parts.length
        ? parts.join('，') + '——账号数据未就绪'
        : '今日还没检查过，查询中…');
    }
    return;
  }
  /* 闪光时机（2026-11-14 复查改）：刷新后的**首次渲染必闪**——否则 F5 时
     数据没变=全程零反馈=「F5 没效果」的体感；之后只在值变化时闪（60s
     轮询数据没变也闪=噪音）。 */
  const changed = el.textContent !== (done + '/' + total);
  const firstRender = !window.__kpiRendered;
  el.textContent = done + '/' + total;
  el.className = 'kpi-value value' + (done !== total ? ' warn' : '');
  if (changed || firstRender) flashCard(el.closest('.kpi.card') || el.parentElement);
  window.__kpiRendered = true;
  /* 0 完成 = critical；部分完成 = warn；全部完成 = 无紧迫（紧迫度只看合并结果，不碰统计） */
  setUrgency('k-today', done === total ? '' : (done > 0 ? 'warn' : 'critical'));
  kpiSet('k-today-sub', done === total ? '今日全部完成' : (total - done) + ' 项未完成');
}

/* 凭证健康的顶部 KPI 卡已删（2026-11-16 四卡减两卡）：绑定数摘要由账号页
   凭证健康抽屉 renderCredHealth 继续承担，此处不再有第二份写入。 */

/* =========================== 心跳：已运行 + 下次巡查 ===========================
   全局唯一的 heartbeatTimer（30 秒一拍），「已运行」和「下次巡查」都从这里刷。
   计算一律 target - Date.now()：起点只认 Python 端给的数据（pid 文件 started_at /
   config 的巡查时刻），严禁拿页面打开时刻之类伪造守护进程的数据。 */
let heartbeatTimer = null;
const PAGE_BOOT = Date.now();   // 仅用于「本次会话」兜底显示，与守护进程数据无关
const hbState = { running: false, startedAtRaw: '', startedAt: null, times: [] };

function parseStamp(text){
  const m = String(text || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : null;
}

function fmtUptime(ms){
  const min = Math.floor(ms / 60000);
  if (min < 1) return '不到 1 分钟';
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  if (d > 0) return d + ' 天 ' + h + ' 小时';
  if (h > 0) return h + ' 小时 ' + m + ' 分';
  return m + ' 分钟';
}

/* 最近的下一个巡查点：每次 tick 都重算；已过今日时刻自动指向明日同一时刻，
   返回值永远晚于 now（归零后下一拍自动切到下一个点，永不出现负数） */
function computeNextRun(now){
  let best = null;
  hbState.times.forEach(function(t){
    const m = String(t).trim().match(/^(\d{1,2}):(\d{1,2})$/);
    if (!m) return;
    const cand = new Date(now.getFullYear(), now.getMonth(), now.getDate(), +m[1], +m[2]);
    if (cand.getTime() <= now.getTime()) cand.setDate(cand.getDate() + 1);
    if (!best || cand.getTime() < best.getTime()) best = cand;
  });
  return best;
}

function renderUptime(){
  const el = document.getElementById('d-since');
  if (!el) return;
  if (!hbState.running) { el.textContent = '-'; el.title = ''; return; }
  if (hbState.startedAt) {
    /* 状态条本身已有「运行」标签，这里只给时长，不再重复「已运行」 */
    el.textContent = fmtUptime(Date.now() - hbState.startedAt.getTime());
    el.title = '启动于 ' + hbState.startedAtRaw;
  } else {
    /* started_at 拿不到（老版 pid 文件只有 pid）：老实标注是控制台会话时长 */
    el.textContent = fmtUptime(Date.now() - PAGE_BOOT) + '（会话）';
    el.title = '守护进程未上报启动时间，此处显示本控制台页面的打开时长';
  }
}

function renderNextRun(){
  /* 2026-11-16 四卡减两卡：顶部「下次巡查」卡删除，唯一落点是定时页状态条
     #d-next（原先 loadSchedule 也写它=双写者，已拆除，此处是唯一写者）。
     格式：运行中 = 'HH:MM · N 小时 N 分后'；已暂停 = '已暂停'；无时间点 = '—' */
  const el = document.getElementById('d-next');
  if (!el) return;
  if (!hbState.running) { el.textContent = '已暂停'; return; }
  const next = computeNextRun(new Date());
  if (!next) { el.textContent = '—'; return; }
  const pad = function(n){ return (n < 10 ? '0' : '') + n; };
  const min = Math.round(Math.max(0, next.getTime() - Date.now()) / 60000);
  const h = Math.floor(min / 60), m = min % 60;
  const rel = min === 0 ? '即将执行'
    : (h > 0 ? h + ' 小时 ' + m + ' 分后' : m + ' 分钟后');
  el.textContent = pad(next.getHours()) + ':' + pad(next.getMinutes()) + ' · ' + rel;
}

function tickHeartbeat(){ renderUptime(); renderNextRun(); }

function startHeartbeat(){
  if (!heartbeatTimer) heartbeatTimer = setInterval(tickHeartbeat, 30000);
}
function stopHeartbeat(){
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

/* 体力临满：最近一次「信息查询」结果里 ≥85% 的游戏数 */
function renderKpiResin(d){
  const el = document.getElementById('k-resin');
  if (!el) return;
  if (!d || d.ok === false) return;
  const games = d.games || [];
  let hot = 0, withRes = 0;
  games.forEach(function(g){
    if (!g.ok || !g.resource || g.resource.percent == null) return;
    withRes++;
    if (g.resource.percent >= 85) hot++;
  });
  el.textContent = withRes ? String(hot) : '–';
  el.className = 'kpi-value value' + (hot ? ' warn' : '');
  setUrgency('k-resin', hot > 0 ? 'warn' : '');
  kpiSet('k-resin-sub', withRes
    ? (hot ? hot + ' 款即将溢出' : '体力都还充裕')
    : '到「信息查询」查询后显示');
}

/* ========================= 24 小时标尺 ========================= */
function renderRuler(times){
  const box = document.getElementById('d-ruler');
  if (!box) return;
  let html = '<div class="ruler-track"></div>';
  [0, 6, 12, 18, 24].forEach(function(h){
    html += '<div class="ruler-tick" style="left:' + (h / 24 * 100) + '%">' +
      (h < 10 ? '0' + h : h) + ':00</div>';
  });
  if (!times.length) {
    html += '<div class="ruler-empty">还没有时间点，点击时间轴任意位置即可添加</div>';
  }
  times.forEach(function(t){
    const m = String(t).match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return;
    const pct = ((+m[1] * 60 + +m[2]) / 1440 * 100).toFixed(3);
    html += '<div class="ruler-dot' + (t === selTime ? ' sel' : '') +
            '" data-t="' + t + '" style="left:' + pct + '%" title="' + t + '">' +
            '<span>' + t + '</span></div>';
  });
  box.innerHTML = html;
}

/* ========================= 底部日志控制台 ========================= */
let consoleLoaded = false;
let consoleShowAll = false;   // 展开视图：false=用户视图（隐藏系统消息）

function renderConsole(d){
  const body = document.getElementById('console-body');
  if (!body) return;
  if (!d || d.ok === false) {
    body.innerHTML = '<span class="console-empty">' +
      escHtml((d && d.message) || '读取失败，请点「刷新」重试。') + '</span>';
    return;
  }
  /* 事件流：后端分类好 level/noise；旧响应无 events 时全部按 info 兜底 */
  const events = (d.events && d.events.length)
    ? d.events
    : (d.lines || []).map(function(t){ return {level: 'info', noise: false, text: t}; });
  if (!events.length) {
    body.innerHTML = '<span class="console-empty">还没有日志。</span>';
    return;
  }
  /* 用户视图：噪音块折叠成一条汇总，「显示」可切原始流 */
  const visible = consoleShowAll ? events
    : events.filter(function(e){ return !e.noise; });
  const hidden = events.length - visible.length;
  let html = '';
  if (hidden > 0 || consoleShowAll) {
    html += '<div class="console-fold">' +
      (consoleShowAll ? '正在显示全部'
                      : '已隐藏 ' + hidden + ' 条系统消息 · <a id="console-toggle">显示</a>') +
      (consoleShowAll ? ' · <a id="console-toggle">只看关键</a>' : '') + '</div>';
  }
  html += visible.map(function(e){
    let cls = 'cline';
    if (e.level === 'error') cls += ' c-err';
    else if (e.level === 'warn') cls += ' c-warn';
    else if (/推送成功/.test(e.text)) cls += ' c-ok';
    const marked = escHtml(e.text).replace(
      /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/, '<span class="c-time">$1</span>')
      .replace(/\n/g, '<br>');   /* 后端按块合并：traceback 等多行块保留换行 */
    return '<div class="' + cls + '">' + marked + '</div>';
  }).join('');
  body.innerHTML = html;
  body.scrollTop = body.scrollHeight;
}

function loadConsole(){
  fetch('/api/logtail?n=200').then(function(r){ return r.json(); })
    .then(function(d){ consoleLoaded = true; renderConsole(d); })
    .catch(function(){
      const body = document.getElementById('console-body');
      if (body) body.innerHTML = '<span class="console-empty">读取日志失败，请点「刷新」。</span>';
    });
}

/* 折叠条：取最新一条「非噪音」行——收起条的价值在一眼看到最近发生的有用的事，
   而最新任意行大概率是守护进程生命周期噪音（实测占比 ~75-80%）。
   读失败静默——底部条不是关键路径。 */
function loadConsoleLast(){
  fetch('/api/logtail?n=60&useful=1').then(function(r){ return r.json(); })
    .then(function(d){
      if (!d || d.ok === false) return;
      const lines = d.lines || [];
      const last = document.getElementById('console-last');
      if (last && lines.length) {
        last.textContent = lines[lines.length - 1].split('\n')[0].replace(/^\S+\s+/, '');
      }
    }).catch(function(){ /* 静默 */ });
}
loadConsoleLast();
setInterval(loadConsoleLast, 30000);

/* 「显示系统消息 / 只看关键」切换：console-body 是静态元素，委托只绑一次 */
document.getElementById('console-body').addEventListener('click', function(e){
  if (e.target && e.target.id === 'console-toggle') {
    consoleShowAll = !consoleShowAll;
    loadConsole();
  }
});

document.getElementById('log-console').addEventListener('toggle', function(){
  if (this.open && !consoleLoaded) loadConsole();
});
document.getElementById('btn-console-refresh').addEventListener('click', function(e){
  // 阻止 summary 的默认展开/收起行为，只刷新
  e.preventDefault();
  e.stopPropagation();
  loadConsole();
});

/* =========================== 启动 =========================== */
/* 扫码选择弹窗：勾选变化时同步「下一步」按钮可用性（至少勾一款） */
const pickList = document.getElementById('pick-list');
if (pickList) pickList.addEventListener('change', updatePickNext);
/* 秒开：先把 localStorage 里的上次数据画出来（KPI/报表/实时面板），
   下面的 switchTab 会发起真实请求做后台静默刷新，数据到手平滑替换 */
renderCachedData();
const hash = (location.hash || '').replace('#', '');
/* 卡片数据到达闪光（2026-11-14 用户裁决恢复）：950ms 渐隐，重触发防连点 */
function flashCard(el) {
  if (!el || !el.classList) return;
  el.classList.remove('rl-flash');
  void el.offsetWidth;   // 强制 reflow 重启动画
  el.classList.add('rl-flash');
}

/* 启动页签：URL hash 优先 → F5 记忆（rl-tab）→ 默认每日报表。
   位置纪律：必须在脚本尾——顶层 let（liveLoaded 等）全就位后才能
   switchTab 触发加载链，过早调用会撞 TDZ 把整个启动链炸掉（实锤） */
switchTab(PANEL_NAMES.indexOf(hash) >= 0 ? hash
  : (PANEL_NAMES.indexOf(localStorage.getItem('rl-tab')) >= 0
     ? localStorage.getItem('rl-tab') : 'history'));
/* 预载每日报表数据（接口秒回）：恢复到任意页签时切回 history 零等待，
   消除「切页先空后填」的卡顿感 */
/* 恢复 history 页时 switchTab 已加载过，双份请求+闪两次——只补其它页签 */
if (activeTab !== 'history') {
  loadHistory();
  loadLive(false);
}
refreshNotice();
loadDevice();
loadAccounts();      // 用 config 里的真实巡检开关覆盖页面默认勾选
loadThresholds();
loadSchedule();      // 状态先拉一次，展开时不会闪空
loadAutostart();

/* =========================== 刷新快捷键 ===========================
   pywebview 把 WebView2 的浏览器快捷键关掉了（非 debug 时
   AreBrowserAcceleratorKeysEnabled=False），F5/Ctrl+R 原本什么都不做。
   页面自己接管：阻止默认行为后主动 reload，配合下面的整页闪烁即为刷新反馈。

   绑定点只在文件上方那一个 document keydown（addtime 弹窗那段，先调 rlReloadKey）；
   这里只定义判定与动作，不再单独 addEventListener——document 上多挂一个 keydown
   会让 tests/rl_deep_test.js 的 T4.3「每个(元素,事件)对恰好绑定 1 次」失败。 */

function rlReloadKey(e){
  var k = (e.key || '').toLowerCase();
  if (e.key === 'F5' || (e.ctrlKey && (k === 'r' || k === 'f5'))){
    e.preventDefault();
    location.reload();
    return true;
  }
  return false;
}

/* 刷新反馈：整页白闪已随 2026-11-01 减法裁决移除（转圈按钮承载反馈） */

/* ===================== 库街区绑定（鸣潮，2026-11-09 D2b）=====================
   双模：短信登录（主，前端嵌极验 v4 人肉过验证）+ Token 粘贴（兜底）。
   短信走 /api/kuro/sms/send + /sms/login；token 走 /api/kuro/verify + /save。
   gt4.js 加载失败只影响短信模式（toast 引导切 token），不挡绑定。 */

let kuroCaptcha = null;          // 极验 captchaObj（懒初始化，弹窗内复用）
let kuroCaptchaBroken = false;   // gt4.js 加载失败 → 短信模式置灰引导 token
let kuroSmsTimer = null;
let kuroSmsLeft = 0;

function startKuro(){
  /* 库街区绑定与米游社/森空岛同流程：先选游戏，再进绑定弹窗 */
  openPickModal('k');
}

function startKuroDialog(){
  document.getElementById('kuro-stage').hidden = false;
  // 每次进入都清空旧输入：短信码是一次性的，残留只会诱导误提交
  document.getElementById('kuro-phone').value = '';
  document.getElementById('kuro-code').value = '';
  kuroSwitchMode('sms');
  kuroStatus('');
  kuroTokenStatus('');
}

function closeKuro(){
  document.getElementById('kuro-stage').hidden = true;
}

function kuroSwitchMode(mode){
  const sms = mode !== 'token';
  document.getElementById('kuro-mode-sms').classList.toggle('on', sms);
  document.getElementById('kuro-mode-token').classList.toggle('on', !sms);
  document.getElementById('kuro-sms-pane').hidden = !sms;
  document.getElementById('kuro-token-pane').hidden = sms;
}

function kuroStatus(text, cls){
  const el = document.getElementById('kuro-status');
  el.textContent = text || '';
  el.className = 'kuro-status' + (cls ? ' ' + cls : '');
}

function kuroTokenStatus(text, cls){
  const el = document.getElementById('kuro-token-status');
  el.textContent = text || '';
  el.className = 'kuro-status' + (cls ? ' ' + cls : '');
}

function kuroPhone(){
  return document.getElementById('kuro-phone').value.trim();
}

/* 极验 v4 懒初始化：gt4.js 在 head 里 defer 加载；失败置 broken 引导 token 模式。
   关键参数对齐 Arietta（WebView2 实测可弹的参考实现）：product='bind' +
   showBox() 弹窗、protocol 强制 https——http 页面下 geetest 自动探测出
   http:// 端点，showCaptcha() 全程静默不弹（2026-11-09 真机取证）。 */
function kuroEnsureCaptcha(){
  return new Promise(function(resolve, reject){
    if (kuroCaptcha) { resolve(kuroCaptcha); return; }
    if (typeof window.initGeetest4 !== 'function') {
      kuroCaptchaBroken = true;
      reject(new Error('人机验证组件未加载（需要联网访问极验）'));
      return;
    }
    let settled = false;
    const done = function(fn, arg){ if (!settled) { settled = true; fn(arg); } };
    const fallback = setTimeout(function(){
      done(reject, new Error('人机验证初始化超时（极验接口连不上），可改用「Token 粘贴」模式'));
    }, 10000);
    try {
      window.initGeetest4({
        captchaId: 'ec4aa4174277d822d73f2442a165a2cd',
        product: 'bind',
        language: 'zho',
        protocol: 'https://',
      }, function(captchaObj){
        kuroCaptcha = captchaObj;
        // bind 模式必须先 appendTo 挂载再 showCaptcha，否则弹窗静默不出现
        //（真机取证：缺这步时 onBoxShow 永不触发、display 恒 none）
        try { captchaObj.appendTo(document.getElementById('kuro-captcha')); } catch (e) {}
        captchaObj.onSuccess(function(){
          const v = captchaObj.getValidate();
          if (!v) return;
          kuroDoSendSms(JSON.stringify(v));
          captchaObj.reset();
        });
        captchaObj.onError(function(){
          kuroStatus('人机验证出错，请重试', 'err');
          try { captchaObj.reset(); } catch (e) {}
        });
        captchaObj.onClose(function(){
          kuroStatus('人机验证已关闭，点「发送验证码」重新开始');
        });
        captchaObj.onReady(function(){
          clearTimeout(fallback);
          done(resolve, captchaObj);
        });
      });
    } catch (e) {
      clearTimeout(fallback);
      done(reject, new Error('人机验证初始化异常：' + e.message));
    }
  });
}

/* bind 模式弹窗：showBox 与 showCaptcha 双保险（v4 版本间 API 命名有漂移），
   并给「弹不出来」一个明确的失败反馈，绝不无限卡在「正在唤起」 */
function kuroShowCaptcha(captcha){
  try { if (typeof captcha.showBox === 'function') captcha.showBox(); } catch (e) {}
  try { if (typeof captcha.showCaptcha === 'function') captcha.showCaptcha(); } catch (e) {}
  setTimeout(function(){
    // 可见性看 .geetest_box（真身 340x386）；box_wrap 是定位壳，恒 0 高
    const box = document.querySelector('[class*="geetest_box_wrap"] .geetest_box');
    const visible = box && getComputedStyle(box).display !== 'none'
      && box.getBoundingClientRect().height > 0;
    if (!visible) {
      kuroStatus('验证窗口未能弹出（网络或组件异常），请重试或改用「Token 粘贴」模式', 'err');
    } else {
      kuroStatus('请完成滑块验证，通过后自动发送短信');
    }
  }, 1500);
}

function kuroSendSms(){
  if (!/^1[3-9]\d{9}$/.test(kuroPhone())) {
    kuroStatus('请先填写正确的手机号（11 位国内号段）', 'err');
    return;
  }
  if (kuroSmsLeft > 0) return;
  const btn = document.getElementById('btn-kuro-send');
  btn.disabled = true;
  kuroStatus('正在唤起人机验证…');
  kuroEnsureCaptcha().then(function(captcha){
    btn.disabled = false;
    kuroShowCaptcha(captcha);       // 用户手动过验证，成功回调里真正发码
  }).catch(function(err){
    btn.disabled = false;
    kuroStatus(err.message + '。可改用「Token 粘贴」模式绑定', 'err');
  });
}

function kuroDoSendSms(geeTestData){
  const btn = document.getElementById('btn-kuro-send');
  kuroStatus('正在发送验证码…');
  postJSON('/api/kuro/sms/send', { mobile: kuroPhone(), gee_test_data: geeTestData })
    .then(function(d){
      if (!d || !d.ok) { kuroStatus((d && d.error) || '发送失败', 'err'); return; }
      kuroStatus(d.message || '验证码已发送', 'ok');
      kuroSmsLeft = 60;
      btn.disabled = true;
      if (kuroSmsTimer) clearInterval(kuroSmsTimer);
      kuroSmsTimer = setInterval(function(){
        kuroSmsLeft -= 1;
        if (kuroSmsLeft <= 0) { clearInterval(kuroSmsTimer); kuroSmsTimer = null; btn.textContent = '发送验证码'; btn.disabled = false; return; }
        btn.textContent = kuroSmsLeft + 's';
      }, 1000);
      btn.textContent = '60s';
      document.getElementById('kuro-code').focus();
    })
    .catch(function(){ kuroStatus('无法连接本地服务', 'err'); });
}

function kuroLogin(){
  const code = document.getElementById('kuro-code').value.trim();
  if (!/^1[3-9]\d{9}$/.test(kuroPhone())) { kuroStatus('手机号格式不对', 'err'); return; }
  if (!/^\d{6}$/.test(code)) { kuroStatus('请输入 6 位短信验证码', 'err'); return; }
  const btn = document.getElementById('btn-kuro-login');
  btn.disabled = true;
  kuroStatus('正在登录…');
  postJSON('/api/kuro/sms/login', { mobile: kuroPhone(), code: code, games: kuroBindTargets })
    .then(function(d){
      btn.disabled = false;
      if (!d || !d.ok) { kuroStatus((d && d.error) || '登录失败', 'err'); return; }
      toast(d.message || '绑定成功');
      closeKuro();
      loadAccounts();
      probeBinding(kuroBindTargets, 'toast');   // 当场验货（#78）
    })
    .catch(function(){ btn.disabled = false; kuroStatus('无法连接本地服务', 'err'); });
}

function kuroSaveToken(){
  const token = document.getElementById('kuro-token').value.trim();
  if (!token) { kuroTokenStatus('请先粘贴 Token', 'err'); return; }
  const btn = document.getElementById('btn-kuro-save');
  btn.disabled = true;
  kuroTokenStatus('正在校验…');
  postJSON('/api/kuro/save', { token: token, games: kuroBindTargets })
    .then(function(d){
      btn.disabled = false;
      if (!d || !d.ok) { kuroTokenStatus((d && d.error) || '校验未通过', 'err'); return; }
      toast(d.message || '绑定成功');
      closeKuro();
      loadAccounts();
      probeBinding(kuroBindTargets, 'toast');   // 当场验货（#78）
    })
    .catch(function(){ btn.disabled = false; kuroTokenStatus('无法连接本地服务', 'err'); });
}

/* ========================= 手机连接（M1） ========================= */
function loadMobile(){
  fetch('/api/mobile/status').then(function(r){ return r.json(); })
    .then(function(d){
      const box = document.getElementById('mobile-toggle');
      const state = document.getElementById('mobile-state');
      if (box) box.checked = !!(d && d.enabled);
      if (state) state.textContent = (d && d.enabled) ? '已开启' : '未开启';
      if (d && d.enabled) loadMobileCode();
    })
    .catch(function(){ /* 主控制台在则必有此端点，失败就保持默认关 */ });
}

var _mobileCodeTimer = null;
function loadMobileCode(){
  fetch('/api/mobile/pair-qr').then(function(r){ return r.json(); })
    .then(function(d){
      const box = document.getElementById('mobile-code');
      if (box && d && d.ok && d.code) box.textContent = d.code;
      const ipBox = document.getElementById('mobile-ip');
      if (ipBox && d && d.ip) ipBox.textContent = d.ip;
    })
    .catch(function(){ /* 配对码拉取失败不打扰，开关仍在 */ });
  // 码 60 秒过期，提前 10 秒换一个，用户看到的始终是当前有效码。
  if (_mobileCodeTimer) clearInterval(_mobileCodeTimer);
  _mobileCodeTimer = setInterval(function(){
    const card = document.getElementById('mobile-card');
    if (!card || !card.open) { clearInterval(_mobileCodeTimer); _mobileCodeTimer = null; return; }
    loadMobileCode();
  }, 50000);
}

(function bindMobileToggle(){
  const box = document.getElementById('mobile-toggle');
  const label = document.getElementById('mobile-toggle-label');
  const card = document.getElementById('mobile-card');
  if (!box) return;
  // 开关在 <summary> 内，点它会冒泡触发 details 开合——拦掉点击冒泡，
  // 让"开/关"和"展开/收起抽屉"互不干扰。
  if (label) {
    label.addEventListener('click', function(e){ e.stopPropagation(); });
    label.addEventListener('keydown', function(e){ e.stopPropagation(); });
  }
  box.addEventListener('change', function(){
    const state = document.getElementById('mobile-state');
    box.disabled = true;
    postJSON('/api/mobile/toggle', { enable: box.checked })
      .then(function(d){
        box.disabled = false;
        if (!d || !d.ok) { box.checked = !box.checked; toast((d && d.message) || '切换失败'); return; }
        if (state) state.textContent = box.checked ? '已开启' : '未开启';
        if (box.checked && card && card.open) loadMobileCode();
      })
      .catch(function(){ box.disabled = false; box.checked = !box.checked; toast('无法连接本地服务'); });
  });
  // 展开抽屉时才拉码（收起态不请求，码放那儿也会过期）。
  if (card) card.addEventListener('toggle', function(){
    if (card.open && box.checked) loadMobileCode();
  });
})();
