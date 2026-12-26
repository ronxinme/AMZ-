/* 亚马逊每日竞品记录工具 · GitHub Pages 静态版 */
'use strict';

/* ===== 需要你改的地方 ===== */
const ACCESS_CODE_SHA256 = '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9'; // 默认口令 admin123，改口令见 README
/* ========================== */

/* 仓库信息自动识别：只要页面是通过 GitHub Pages 打开的，就不用手填 */
const GH = (() => {
  const host = location.hostname || '';
  const seg = location.pathname.split('/').filter(Boolean);
  const forced = new URLSearchParams(location.search).get('repo') || '';
  let owner = '', repo = '';
  if (/^[\w.-]+\/[\w.-]+$/.test(forced)) { const t = forced.split('/'); owner = t[0]; repo = t[1]; }
  else if (/\.github\.io$/i.test(host)) { owner = host.split('.')[0]; repo = seg[0] || ''; }
  return { owner, repo, branch: 'main', file: 'data/products.json', workflow: 'daily-collect.yml' };
})();
const REPO_URL = GH.owner && GH.repo ? `https://github.com/${GH.owner}/${GH.repo}` : 'https://github.com/';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let products = [], historyData = {}, summary = {};
let curShop = 'all', curStatus = 'all', histRange = 30;
let expanded = new Set(), prodExpanded = new Set(), histExpanded = new Set();
let todayKey = null, dates = [];
/* 历史对比的视图状态（存浏览器，刷新后保持） */
let histView = localStorage.getItem('tracker_hist_view') || 'table';
let chartMetric = localStorage.getItem('tracker_chart_metric') || 'price';
let chartScope = localStorage.getItem('tracker_chart_scope') || 'all';
let compareAsins = [];   // 叠加对比中选中的商品 ASIN
const CHART_COLORS = ['#1d5c4d', '#c0392b', '#2563eb', '#d97706', '#7c3aed', '#0891b2',
  '#db2777', '#65a30d', '#ea580c', '#4f46e5', '#0d9488', '#b91c1c'];

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/* 本机预览（localhost）时跳过口令，方便自己检查页面 */
const IS_LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(location.hostname);

function checkGate() {
  if (IS_LOCAL) return true;
  if (sessionStorage.getItem('tracker_ok') === '1') return true;
  $('loginMask').classList.remove('hidden');
  return false;
}
$('btnLogin').onclick = async () => {
  const h = await sha256($('loginPwd').value);
  if (h === ACCESS_CODE_SHA256) { sessionStorage.setItem('tracker_ok', '1'); $('loginMask').classList.add('hidden'); boot(); }
  else $('loginErr').textContent = '口令错误';
};
$('loginPwd').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnLogin').click(); });

/* 数据加载：同源优先，慢/失败自动切到 jsDelivr CDN。
   国内直连 GitHub Pages 常只有 ~8KB/s，history.json 已 6.7MB（gzip ~700KB），
   直连很容易卡住或超时；jsDelivr 直连快 ~15 倍且内容同源。
   缓存版本按天变化：每天采集后能拿到新数据，同一天内不重复穿透 CDN 缓存。 */
const DATA_CDN = 'https://cdn.jsdelivr.net/gh/ronxinme/AMZ-@main/data/';
const DATA_VER = new Date().toISOString().slice(0, 10);
async function loadDataJson(file) {
  const localUrl = './data/' + file + '?v=' + DATA_VER;
  const cdnUrl = DATA_CDN + file + '?v=' + DATA_VER;
  const localP = fetch(localUrl).then(r => {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  });
  try {
    return await Promise.race([localP, new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 1500))]);
  } catch (e) {
    try {
      const r = await fetch(cdnUrl);
      if (!r.ok) throw new Error('CDN HTTP ' + r.status);
      return await r.json();
    } catch (e2) {
      return await localP;
    }
  }
}

async function boot() {
  $('btnActions').href = REPO_URL + '/actions';
  try {
    const [p, h, s] = await Promise.all([
      loadDataJson('products.json'),
      loadDataJson('history.json'),
      loadDataJson('summary.json').catch(() => ({}))
    ]);
    products = Array.isArray(p) ? p : (p.products || []);
    historyData = h && typeof h === 'object' && !Array.isArray(h) ? h : {};
    summary = s || {};
  } catch (e) {
    $('todayTable').innerHTML = '<div style="padding:40px;text-align:center">数据加载失败：请确认已通过 GitHub Pages 打开，且 data/ 目录已上传。</div>';
    return;
  }
  dates = Object.keys(historyData).sort();
  todayKey = dates.length ? dates[dates.length - 1] : new Date().toISOString().slice(0, 10);
  $('emptyTip').classList.toggle('hidden', dates.length > 0);
  renderTokenBox();
  renderAll();
  activateTab((location.hash || '').slice(1) || 'today');
}

/* ---------- 渲染工具 ---------- */
const todayData = () => historyData[todayKey] || {};
const fmtPrice = r => r.price != null
  ? `$${r.price.toFixed(2)}${r.priceOutOfRange ? ' <span class="badge badge-fail" title="' + esc(r.priceNote || '超出预期区间') + '">价格异常</span>' : ''}`
  : '<span class="stock-unknown">—</span>';
const fmtRating = r => r.rating != null ? `<span class="rating">★${r.rating}</span>` : '—';
const fmtReviews = r => r.reviews != null ? `<span class="reviews">${r.reviews}</span>` : '—';
/* 2026-09-25 用户要求：删掉「近月销量」这个数据项（当天表 + 历史对比表都去掉，保持两边一致） */
const fmtBsrS = r => r.bsrSmall ? `<span class="bsr-small">#${r.bsrSmall.rank.toLocaleString()}</span> <span class="pmeta">${esc(r.bsrSmall.label)}</span>` : '<span class="stock-unknown">未获取</span>';
const fmtBsrL = r => r.bsrLarge ? `<span class="bsr-large">#${r.bsrLarge.rank.toLocaleString()} ${esc(r.bsrLarge.label)}</span>` : '—';

/* 库存状态的人类可读短标签，用于「当天数据」和「变化提醒」 */
function stockLabel(s) {
  const k = (s || {}).kind;
  if (k === 'stock') {
    /* 口径按来源分层，绝不把「加购上限」冒充成「库存」：
       amazon_page          → 亚马逊页面原话 Only N left
       cart_only_n_left     → 购物车里亚马逊原话 Only N left（同样是库存）
       atc_seller_available → 亚马逊加购响应原话「the N available from the seller」→ 就是卖家的可售库存
       probe_ge             → 加购 999 被接受，只能说 ≥999
       max_purchasable      → 被夹到 N，亚马逊没说原因，只说「一次最多能买 N 件」 */
    if (s.source === 'amazon_page' || s.basis === 'cart_only_n_left') return `仅剩 ${s.qty} 件`;
    if (s.basis === 'atc_seller_available') return `库存 ${s.qty} 件`;
    if (s.ge || s.basis === 'probe_ge') return `≥ ${s.qty} 件`;
    if (s.basis === 'max_purchasable' || s.confidence === 'medium') return `最多 ${s.qty} 件`;
    return `库存 ${s.qty} 件`;
  }
  if (k === 'purchase_limit') return `限购 ${s.qty}`;
  if (k === 'in_stock_no_qty') return '有货';
  if (k === 'unavailable') return '缺货';
  if (k === 'no_offer') return '无主报价';
  return '未知';
}
/* 探针派生的记录，note 的措辞已经写进单元格/角标自己的 title 里了，
   再拼一遍就成了同一句话说两遍 —— 这类记录不再重复附加 note。 */
function noteAlreadyShown(s) {
  return s.kind === 'purchase_limit'
    || (s.kind === 'stock' && (s.source === 'amazon_page' || s.source === 'cart_probe'));
}

function fmtStock(r) {
  const s = r.stock || { kind: 'unknown' };
  let inner;
  switch (s.kind) {
    case 'stock':
      if (s.source === 'amazon_page') {
        inner = `<span class="stock-qty">仅剩 ${s.qty} 件</span> <span class="pmeta">（亚马逊页面原话）</span>`;
      } else if (s.basis === 'cart_only_n_left') {
        inner = `<span class="stock-qty stock-probe">仅剩 ${s.qty} 件</span> <span class="badge badge-probe" title="加购探针：购物车条目里亚马逊原话 Only N left in stock">加购实测</span>`;
      } else if (s.basis === 'atc_seller_available') {
        inner = `<span class="stock-qty stock-probe">库存 ${s.qty} 件</span>`
          + ` <span class="badge badge-probe" title="加购探针：请求 999 件时亚马逊的加购响应里原话写着「than the ${s.qty} available from the seller you've selected」——这是亚马逊自己说出的卖家可售数量，就是库存">加购实测</span>`;
      } else {
        const badge = s.source === 'cart_probe'
          ? ' <span class="badge badge-probe" title="加购探针：把数量设成 999 加入匿名购物车，读取亚马逊夹紧后的数量">加购实测</span>'
          : (s.source === 'manual' ? ' <span class="badge badge-manual">手工</span>' : '');
        /* 夹紧值只能说明「一次最多能买 N 件」，不敢写成「库存 N 件」——亚马逊这次没给出任何说明 */
        const isClamp = s.basis === 'max_purchasable' || s.confidence === 'medium';
        const text = s.basis === 'probe_ge' || s.ge ? '≥ ' + s.qty + ' 件'
          : isClamp ? '最多 ' + s.qty + ' 件'
            : '库存 ' + s.qty + ' 件';
        const own = isClamp
          ? ` title="加购实测：把数量设成 999 加入匿名购物车，亚马逊把它夹到 ${s.qty}。即「一次最多能买 ${s.qty} 件」——亚马逊这次没有给出任何说明文字，所以无法确定它是库存还是单笔上限"`
          : (s.basis === 'probe_ge' ? ` title="加购实测：请求 999 件被亚马逊接受，只能确定库存 ≥ ${s.qty}"` : '');
        inner = `<span class="stock-qty${s.source === 'cart_probe' ? ' stock-probe' : ''}"${own}>${text}</span>${badge}`;
      }
      break;
    case 'purchase_limit': {
      /* 限购的来源一定是亚马逊自己写的（页面 / 购物车 / 加购响应），不再做任何推断 */
      const where = s.basis === 'per_customer_limit' ? '商品页或购物车'
        : s.basis === 'atc_limit' ? '加购响应' : '亚马逊页面';
      const t = ` title="亚马逊自己写明的单笔限购上限（来自${where}的 limit N per customer 文案）。这是「一次最多能买多少」，不是库存"`;
      inner = `<span class="stock-limit"${t}>限购 ${s.qty}</span>`;
      break;
    }
    case 'in_stock_no_qty': inner = '<span class="stock-noqty">有货，数量未显示</span>'; break;
    case 'unavailable': inner = '<span class="stock-na">不可购买 / 缺货</span>'; break;
    case 'no_offer': inner = '<span class="stock-nooffer">无主报价</span> <span class="pmeta">（亚马逊未展示购买框）</span>'; break;
    default: inner = '<span class="stock-unknown">库存未获取</span>';
  }
  const tips = [];
  if (r.availabilityText) tips.push('亚马逊页面原话：' + r.availabilityText);
  if (s.note && !noteAlreadyShown(s)) tips.push(s.note);
  if (r.stockProbeError) tips.push('加购探针未取到：' + r.stockProbeError);
  if (r.stockProbeVariantAsin) tips.push('买箱实际指向变体子 ASIN ' + r.stockProbeVariantAsin);
  const tip = tips.length ? ` title="${esc(tips.join('\n'))}"` : '';
  return tip ? `<span${tip}>${inner}</span>` : inner;
}
const fmtStatus = r => !r ? '<span class="badge badge-none">未采集</span>'
  : r.captcha ? '<span class="badge badge-fail">验证码</span>'
  : r.ok ? '<span class="badge badge-ok">正常</span>'
  : `<span class="badge badge-fail">${esc(r.error || '异常')}</span>`;

function productCell(p) {
  const rec = todayData()[p.asin] || {};
  const img = rec.image || p.image;
  const imgHtml = img ? `<img class="pimg" src="${esc(img)}" referrerpolicy="no-referrer" onerror="this.outerHTML='<div class=\\'pimg-ph\\'>无图</div>'">` : '<div class="pimg-ph">无图</div>';
  return `<div class="pcell">${imgHtml}<div><div class="pname">${esc(p.name || p.asin)}</div><div class="pmeta"><a class="asin-link mono" href="https://www.amazon.com/dp/${esc(p.asin)}" target="_blank" rel="noopener">${esc(p.asin)}</a> · <span class="shop-chip">${esc(p.shop || '未分店铺')}</span></div></div></div>`;
}

const owns = () => products.filter(p => p.type === 'own');
const kids = id => products.filter(p => p.type === 'compete' && p.parentId === id);

function visibleRows() {
  const rows = [], seen = new Set();
  for (const o of owns()) {
    if (curShop !== 'all' && (o.shop || '默认店铺') !== curShop && !kids(o.id).some(c => (c.shop || '默认店铺') === curShop)) continue;
    rows.push([o, true]); seen.add(o.id);
    if (expanded.has(o.id)) for (const c of kids(o.id)) { rows.push([c, false]); seen.add(c.id); }
  }
  for (const p of products) if (p.type === 'compete' && !seen.has(p.id) && !owns().some(o => o.id === p.parentId)) {
    if (curShop === 'all' || (p.shop || '默认店铺') === curShop) rows.push([p, false]);
  }
  return rows;
}
const statusMatch = r => curStatus === 'all' || (curStatus === 'ok' && r && r.ok) || (curStatus === 'fail' && r && !r.ok) || (curStatus === 'none' && !r);

function renderAll() { renderStockAlert(); renderStats(); renderShopTabs(); renderToday(); renderChanges(); renderHistory(); renderProducts(); renderFoot(); }

function renderStats() {
  const td = todayData();
  const collected = products.filter(p => td[p.asin]).length;
  const ok = products.filter(p => td[p.asin] && td[p.asin].ok).length;
  $('stTotal').textContent = products.length;
  $('stCollected').textContent = `${collected}/${products.length}`;
  $('stOk').textContent = ok;
  $('stFail').textContent = collected - ok;
  $('stFail').classList.toggle('warn', collected - ok > 0);
  $('runInfo').textContent = '数据日期：' + todayKey;
}

function renderShopTabs() {
  const shops = [...new Set(products.map(p => p.shop || '默认店铺'))];
  $('shopTabs').innerHTML = `<span class="shop-tab ${curShop === 'all' ? 'active' : ''}" data-shop="all">全部</span>` +
    shops.map(s => `<span class="shop-tab ${curShop === s ? 'active' : ''}" data-shop="${esc(s)}">${esc(s)}</span>`).join('');
  $('shopTabs').querySelectorAll('.shop-tab').forEach(t => t.onclick = () => { curShop = t.dataset.shop; renderShopTabs(); renderToday(); });
}

function prevRecord(asin) {
  const idx = dates.indexOf(todayKey);
  for (let i = idx - 1; i >= 0; i--) if (historyData[dates[i]] && historyData[dates[i]][asin] && historyData[dates[i]][asin].ok) return historyData[dates[i]][asin];
  return null;
}
function deltaHtml(cur, prev, fmt, invert) {
  if (cur == null) return '';
  if (!prev || prev == null) return '';
  const d = cur - prev;
  if (d === 0) return '';
  const good = invert ? d < 0 : d > 0;
  const color = good ? 'var(--red)' : 'var(--green-ok)';
  return ` <span style="font-size:11px;color:${color}">${d > 0 ? '↑' : '↓'}${Math.abs(d).toLocaleString()}</span>`;
}

function renderToday() {
  const td = todayData();
  const rows = visibleRows().filter(([p]) => statusMatch(td[p.asin]));
  let html = `<table><thead><tr>
    <th style="min-width:270px">商品</th><th>采集售价</th><th>星级</th><th>评论数</th><th>小类 BSR</th><th>大类 BSR</th><th>库存 / 限购</th><th>状态</th><th>采集时间</th>
  </tr></thead><tbody>`;
  for (const [p, isOwn] of rows) {
    const rec = td[p.asin];
    const prev = rec ? prevRecord(p.asin) : null;
    const hasKids = isOwn && kids(p.id).length > 0;
    const caret = hasKids ? `<span class="caret" data-toggle="${p.id}">${expanded.has(p.id) ? '▾' : '▸'}</span>` : '<span class="caret"></span>';
    const time = rec && rec.fetchedAt ? new Date(rec.fetchedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '—';
    html += `<tr class="${isOwn ? 'group-own' : 'row-compete'}">
      <td>${caret}${productCell(p)}</td>
      <td class="num-cell">${fmtPrice(rec || {})}${rec && prev ? deltaHtml(rec.price, prev.price) : ''}</td>
      <td class="num-cell">${fmtRating(rec || {})}</td>
      <td class="num-cell">${fmtReviews(rec || {})}${rec && prev ? deltaHtml(rec.reviews, prev.reviews) : ''}</td>
      <td class="num-cell">${fmtBsrS(rec || {})}${rec && prev && rec.bsrSmall && prev.bsrSmall ? deltaHtml(rec.bsrSmall.rank, prev.bsrSmall.rank, null, true) : ''}</td>
      <td class="num-cell">${fmtBsrL(rec || {})}</td>
      <td class="num-cell">${fmtStock(rec || {})}</td>
      <td>${fmtStatus(rec)}</td>
      <td class="pmeta">${time}</td>
    </tr>`;
  }
  if (!rows.length) html += '<tr><td colspan="9" style="text-align:center;color:#98a8a4;padding:30px">暂无数据，请先在 GitHub 仓库手动触发一次采集</td></tr>';
  html += '</tbody></table>';
  $('todayTable').innerHTML = html;
  $('todayTable').querySelectorAll('[data-toggle]').forEach(el => el.onclick = () => {
    const id = el.dataset.toggle; expanded.has(id) ? expanded.delete(id) : expanded.add(id); renderToday();
  });
}

function renderChanges() {
  const td = todayData();
  const changes = [];
  for (const p of products) {
    const r = td[p.asin], prev = prevRecord(p.asin);
    if (!r || !r.ok || !prev) continue;
    const items = [];
    if (r.price != null && prev.price != null && Math.abs(r.price - prev.price) > 0.001) items.push(`售价 $${prev.price} → $${r.price}`);
    if (r.reviews != null && prev.reviews != null && r.reviews !== prev.reviews) items.push(`评论 ${prev.reviews} → ${r.reviews}`);
    if (r.bsrSmall && prev.bsrSmall && r.bsrSmall.rank !== prev.bsrSmall.rank) items.push(`小类BSR #${prev.bsrSmall.rank} → #${r.bsrSmall.rank}`);
    // 库存/在售状态变化：竞品断货或补货，往往比价格更值得第一时间知道
    const sPrev = stockLabel(prev.stock), sNow = stockLabel(r.stock);
    if (sPrev !== sNow) items.push(`库存 ${sPrev} → ${sNow}`);
    if (items.length) changes.push(`<b>${esc(p.name || p.asin)}</b>：${items.join('；')}`);
  }
  $('changesBox').innerHTML = changes.length
    ? '<b>较上一次成功采集的变化：</b><br>' + changes.join('<br>')
    : (Object.keys(td).length ? '较上一次成功采集：本次没有检测到价格 / 评论数 / BSR / 库存 变化。' : '');
}

/* ==================== 库存预警 ==================== */
/* 亚马逊只在库存偏低时才肯露出数字，所以「仅剩 N 件」本身就是信号。
   分三档呈现：
     1 = 自有商品出问题（断货 / 无主报价 / 仅剩很少）→ 需要立刻处理
     2 = 竞品的库存信号（断货 / 仅剩很少）→ 抢排名的机会窗口
     3 = 其他拿到精确数字的（仅剩较多 / 限购）→ 仅供参考
   「有货，数量未显示」不列出来 —— 亚马逊本来就不给数字，占了绝大多数，列了会淹没重点。 */
const LOW_KEY = 'tracker_low_stock';
const LOW_OPTS = [3, 5, 10, 20, 30, 50];
let lowStockQty = Number(localStorage.getItem(LOW_KEY)) || 10;
if (LOW_OPTS.indexOf(lowStockQty) < 0) lowStockQty = 10;
const ALERT_CLS = { 1: 'chip-red', 2: 'chip-amber', 3: 'chip-gray' };

function stockAlerts() {
  const td = todayData();
  const g = { 1: [], 2: [], 3: [] };
  let fail = 0, pending = 0;

  for (const p of products) {
    const r = td[p.asin];
    if (!r) { pending++; continue; }
    if (!r.ok) { fail++; continue; }
    const isOwn = p.type === 'own';
    const s = r.stock || { kind: 'unknown' };
    const nowL = stockLabel(s);
    const prev = prevRecord(p.asin);
    const prevL = prev ? stockLabel(prev.stock) : '';
    const item = {
      nm: p.name || p.asin,
      asin: p.asin,
      chg: prevL && prevL !== nowL ? prevL : '',
      tip: [r.availabilityText, s.note].filter(Boolean).join('｜')
    };
    /* 断货/无主报价 → 直接进「需处理 / 机会窗口」 */
    if (s.kind === 'unavailable') g[isOwn ? 1 : 2].push(Object.assign(item, { tag: '已断货 / 不可购买' }));
    else if (s.kind === 'no_offer') g[isOwn ? 1 : 2].push(Object.assign(item, { tag: '无主报价（无购买框）' }));
    /* 库存和限购都按「数字小 = 越该看」来分流：
       数字小的（≤ 低库存阈值）进「自有·需处理 / 竞品·机会窗口」，
       数字大的进「其他精确数量」当信息垫底。
       限购也走这条 —— 自家商品被限制单笔只能买 1 件，是要处理的事；
       竞品被限购，是抢单的窗口。不能让它们掉进「其他」里没人看见。 */
    else if ((s.kind === 'stock' || s.kind === 'purchase_limit') && s.qty != null && s.qty <= lowStockQty) {
      g[isOwn ? 1 : 2].push(Object.assign(item, { tag: stockLabel(s) }));
    } else if (s.kind === 'stock' || s.kind === 'purchase_limit') {
      g[3].push(Object.assign(item, { tag: stockLabel(s) }));
    }
  }

  /* 组内排序：断货/无主报价（没有数字）排最前，其余按数量从小到大 */
  const num = it => { const m = String(it.tag).match(/\d+/); return m ? parseInt(m[0], 10) : -1; };
  const bySev = (a, b) => num(a) - num(b);
  g[1].sort(bySev); g[2].sort(bySev); g[3].sort(bySev);
  return { g, fail, pending };
}

function alertChip(it, lv) {
  const tip = it.tip ? ' title="' + esc(it.tip) + '"' : '';
  const chg = it.chg ? ' <span class="chg">（上次「' + esc(it.chg) + '」）</span>' : '';
  return '<span class="alert-chip ' + ALERT_CLS[lv] + '"' + tip + '>'
    + '<a href="https://www.amazon.com/dp/' + esc(it.asin) + '" target="_blank" rel="noopener">' + esc(it.nm) + '</a>'
    + ' · ' + esc(it.tag) + chg + '</span>';
}

/* 三个分组都可折叠，折叠状态记在浏览器里 */
const FOLD_KEY = 'tracker_alert_folded';
function foldedGroups() {
  try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || '[]')); } catch (e) { return new Set(); }
}
function saveFolded(set) { try { localStorage.setItem(FOLD_KEY, JSON.stringify([...set])); } catch (e) {} }

function renderStockAlert() {
  const box = $('stockAlert');
  if (!box) return;
  if (!dates.length) { box.classList.add('hidden'); return; }
  const { g, fail, pending } = stockAlerts();
  const hot = g[1].length + g[2].length;
  const folded = foldedGroups();
  box.className = 'alert-box ' + (g[1].length ? 'has-danger' : (hot ? 'has-warn' : 'all-clear'));

  /* 分组表头本身就是折叠按钮：点一下收起 / 展开 */
  const group = (key, label, cls, arr, lv) => {
    if (!arr.length) return '';
    const fold = folded.has(key);
    return '<div class="alert-group' + (fold ? ' folded' : '') + '">'
      + '<button type="button" class="ag-label ' + cls + '" data-fold="' + key + '" aria-expanded="' + (fold ? 'false' : 'true') + '" title="点一下' + (fold ? '展开' : '收起') + '「' + label + '」">'
      + '<span class="ag-caret">' + (fold ? '▸' : '▾') + '</span>' + label + '<span class="ag-count">' + arr.length + '</span></button>'
      + '<span class="alert-chips">' + arr.map(x => alertChip(x, lv)).join('') + '</span></div>';
  };

  const opt = LOW_OPTS.map(v => '<option value="' + v + '"' + (v === lowStockQty ? ' selected' : '') + '>≤' + v + ' 件</option>').join('');
  const head = '<div class="alert-head"><span>⚠️ 库存预警</span>'
    + '<span class="alert-meta">数据日期 ' + esc(todayKey) + ' · 低库存阈值</span>'
    + '<select id="lowStockSel" title="「仅剩 N 件」的 N 不超过这个值，就当成低库存列出来">' + opt + '</select>'
    + '<span class="alert-meta">· 自有需处理 ' + g[1].length + ' · 竞品信号 ' + g[2].length + '</span></div>';

  let body = group('own', '自有商品·需处理', 'ag-red', g[1], 1)
    + group('compete', '竞品·机会窗口', 'ag-amber', g[2], 2)
    + group('other', '其他精确数量', 'ag-gray', g[3], 3);
  if (!body) body = '<div class="alert-clear">✅ 今天没有需要关注的库存异常：没有商品断货，也没有商品的「仅剩 N 件」低到阈值以下。</div>';

  let foot = '';
  if (fail || pending) {
    foot = '<div class="alert-foot">另有'
      + (fail ? ' <b>' + fail + '</b> 个商品采集异常' : '')
      + (fail && pending ? '、' : '')
      + (pending ? ' ' + pending + ' 个商品未采集' : '')
      + ' —— 到「📋 当天数据」页把「状态」筛成「异常/未采到」就能看到具体是哪些。</div>';
  }

  box.innerHTML = head + body + foot;
  $('lowStockSel').onchange = e => {
    lowStockQty = Number(e.target.value) || 10;
    localStorage.setItem(LOW_KEY, String(lowStockQty));
    renderStockAlert();
  };
  /* 事件委托：整个面板只绑一次，重渲染后依然有效 */
  box.querySelectorAll('[data-fold]').forEach(btn => {
    btn.onclick = () => {
      const key = btn.dataset.fold;
      const set = foldedGroups();
      if (set.has(key)) set.delete(key); else set.add(key);
      saveFolded(set);
      renderStockAlert();
    };
  });
}

/* 历史表格列很窄，这里用紧凑写法 + 悬浮提示，避免折行 */
function histStock(r) {
  const s = r.stock || { kind: 'unknown' };
  const raw = [];
  if (r.availabilityText) raw.push('亚马逊原话：' + r.availabilityText);
  if (s.note && !noteAlreadyShown(s)) raw.push(s.note);
  if (r.stockProbeError) raw.push('加购探针未取到：' + r.stockProbeError);
  if (r.stockProbeVariantAsin) raw.push('买箱实际指向变体子 ASIN ' + r.stockProbeVariantAsin);
  const tip = raw.length ? '｜' + esc(raw.join('｜')) : '';
  switch (s.kind) {
    case 'stock':
      if (s.source === 'amazon_page') return `<span class="stock-qty" title="亚马逊页面原话「Only ${s.qty} left in stock」">仅剩 ${s.qty} 件</span>`;
      if (s.basis === 'cart_only_n_left') return `<span class="stock-qty stock-probe" title="加购实测：购物车条目里亚马逊原话 Only ${s.qty} left in stock${tip}">仅剩 ${s.qty} 件</span>`;
      if (s.basis === 'atc_seller_available') return `<span class="stock-qty stock-probe" title="加购实测：请求 999 件时亚马逊的加购响应里原话写着「than the ${s.qty} available from the seller you've selected」—— 亚马逊自己说出的卖家可售数量，就是库存${tip}">库存 ${s.qty} 件</span>`;
      if (s.basis === 'probe_ge' || s.ge) return `<span class="stock-qty stock-probe" title="加购实测：请求 999 件被接受，只能确定 ≥${s.qty}${tip}">≥${s.qty} 件</span>`;
      if (s.basis === 'max_purchasable' || s.confidence === 'medium') return `<span class="stock-qty stock-probe" title="加购实测：亚马逊把数量夹到 ${s.qty}，即一次最多能买 ${s.qty} 件（亚马逊这次没给出任何说明文字，无法确定是库存还是单笔上限）${tip}">最多 ${s.qty} 件</span>`;
      return `<span class="stock-qty stock-probe" title="加购实测${tip}">${s.qty} 件</span>`;
    case 'purchase_limit': {
      /* 限购一律来自亚马逊自己写的文案，不再有任何推断；但仍如实标出它写在哪一处 */
      const where = s.basis === 'per_customer_limit' ? '商品页或购物车'
        : s.basis === 'atc_limit' ? '加购响应' : '亚马逊页面';
      return `<span class="stock-limit" title="亚马逊自己写明的单笔限购上限 ${s.qty} 件（来自${where}里的 limit N per customer 文案）。这是「一次最多能买多少」，不是库存${tip}">限购 ${s.qty}</span>`;
    }
    case 'in_stock_no_qty': return `<span class="stock-noqty" title="有货，但亚马逊没给数量${tip}">有货</span>`;
    case 'unavailable': return `<span class="stock-na" title="不可购买 / 缺货${tip}">缺货</span>`;
    case 'no_offer': return `<span class="stock-nooffer" title="亚马逊没有展示购买框（可能只剩第三方卖家，或该 ASIN 已下架）${tip}">无主报价</span>`;
    default: return `<span class="stock-unknown" title="库存未获取${tip}">未知</span>`;
  }
}
const histPrice = r => {
  if (r.price != null) return `$${r.price.toFixed(2)}${r.priceOutOfRange ? ` <span class="hist-fail" title="${esc(r.priceNote || '超出预期价格区间')}">⚠</span>` : ''}`;
  if (r.priceVoided) return `<span class="stock-unknown" title="${esc(r.priceNote || '该日价格已作废')}">作废</span>`;
  return '<span class="stock-unknown">—</span>';
};

/* 历史对比：每个指标占一行，指标名固定在左侧，日期列只显示数值 */
const HIST_METRICS = [
  { key: 'price',   label: '售价',     cell: histPrice },
  { key: 'rating',  label: '星级',     cell: r => r.rating != null ? `<span class="rating">★${r.rating}</span>` : '<span class="stock-unknown">—</span>' },
  { key: 'reviews', label: '评论数',   cell: r => r.reviews != null ? `<span class="reviews">${r.reviews}</span>` : '<span class="stock-unknown">—</span>' },
  { key: 'bsr',     label: '小类BSR',  cell: r => r.bsrSmall
      ? `<span class="bsr-small" title="${esc(r.bsrSmall.label || '')}">#${r.bsrSmall.rank.toLocaleString()}</span>`
      : '<span class="stock-unknown">—</span>' },
  { key: 'stock',   label: '库存',     cell: histStock }
];
/* 日期列宽：按「(可用宽度 − 固定两列) ÷ 日期数」均分，但限制在 [MIN, MAX] 之间。
   2026-09-25 用户反馈「日期下面的数据左右间距太大」：以前没有上限，
   日期只有 2–3 列时每列被撑到 250px 以上，数字孤零零悬在列中间、左右全是空白。
   加上限之后列就贴着数字了；日期多时超出容器会自然横向滚动，不受影响。 */
const HIST_COL_W = 252, HIST_MET_W = 76, HIST_DATE_MIN = 128, HIST_DATE_MAX = 158;

function histCell(r, mt) {
  if (!r) return '<span class="hist-void">—</span>';
  if (r.ok === false) return `<span class="hist-fail" title="${esc(r.error || '采集失败')}">✕</span>`;
  return mt.cell(r);
}

/* 量一下历史表格可用宽度，好让日期列自动撑满容器 */
function histAvailableWidth() {
  const el = $('historyTable');
  let w = el ? el.clientWidth : 0;
  if (!w) { const c = document.querySelector('.container'); w = c ? c.clientWidth - 28 : 1200; }
  return Math.max(640, w);
}

function renderHistory() {
  if (histView === 'chart') { renderHistoryChart(); return; }
  renderHistoryTable();
}

function renderHistoryTable() {
  let ds = dates.slice(-histRange);
  const tomorrow = new Date((ds.length ? ds[ds.length - 1] : todayKey) + 'T00:00:00Z');
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const tKey = tomorrow.toISOString().slice(0, 10);
  ds = ds.concat([tKey]);
  const rows = [];
  const seen = new Set();
  for (const o of owns()) {
    rows.push([o, true]); seen.add(o.id);
    if (histExpanded.has(o.id)) for (const c of kids(o.id)) { rows.push([c, false]); seen.add(c.id); }
  }
  for (const p of products) if (p.type === 'compete' && !seen.has(p.id) && !owns().some(o => o.id === p.parentId)) rows.push([p, false]);

  // 列宽：前两列固定，日期列均分剩余宽度（限制在 MIN~MAX 之间；放不下就横向滚动）
  const wrapW = histAvailableWidth();
  const fixedW = HIST_COL_W + HIST_MET_W;
  const base = Math.min(HIST_DATE_MAX, Math.max(HIST_DATE_MIN, Math.floor((wrapW - fixedW) / ds.length)));
  const width = fixedW + base * ds.length;

  let html = `<table class="hist-table" style="width:${width}px"><colgroup>`
    + `<col style="width:${HIST_COL_W}px"><col style="width:${HIST_MET_W}px">`
    + ds.map(() => `<col style="width:${base}px">`).join('')
    + `</colgroup><thead><tr><th class="prod-col">商品信息</th><th class="metric-col">指标</th>`;
  for (const d of ds) html += `<th class="date-col">${d.slice(5).replace('-', '月')}日${d === tKey ? '（预）' : ''}</th>`;
  html += '</tr></thead><tbody>';

  for (const [p, isOwn] of rows) {
    const caret = isOwn ? `<span class="caret" data-htoggle="${p.id}">${histExpanded.has(p.id) ? '▾' : '▸'}</span>` : '<span class="caret"></span>';
    HIST_METRICS.forEach((mt, mi) => {
      const pos = mi === 0 ? 'pr-first' : (mi === HIST_METRICS.length - 1 ? 'pr-last' : 'pr-mid');
      html += `<tr class="${isOwn ? 'group-own' : 'row-compete'} ${pos}">`;
      if (mi === 0) html += `<td class="prod-col" rowspan="${HIST_METRICS.length}">${caret}${productCell(p)}</td>`;
      html += `<td class="metric-col">${mt.label}</td>`;
      for (const d of ds) html += `<td class="date-col num-cell">${histCell((historyData[d] || {})[p.asin], mt)}</td>`;
      html += '</tr>';
    });
  }
  html += '</tbody></table>';
  $('historyTable').innerHTML = html;
  $('historyTable').querySelectorAll('[data-htoggle]').forEach(el => el.onclick = () => {
    const id = el.dataset.htoggle; histExpanded.has(id) ? histExpanded.delete(id) : histExpanded.add(id); renderHistory();
  });
}

/* ==================== 历史对比 · 曲线视图 ====================
   纯 SVG 手绘，不依赖任何外部图表库 / CDN —— GitHub Pages 离线可用。
   两种呈现：①「单品趋势」每个商品一张小图，28 个商品一眼扫完；
             ②「叠加对比」把挑中的商品画在同一张大图上，方便自家 vs 竞品直接比。 */
const CHART_METRICS = {
  price:   { label: '售价',     fmt: v => '$' + v.toFixed(2), tick: v => '$' + v.toFixed(v < 10 ? 1 : 0) },
  rating:  { label: '星级',     fmt: v => '★' + v.toFixed(1), tick: v => v.toFixed(1) },
  reviews: { label: '评论数',   fmt: v => v.toLocaleString(), tick: v => v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(Math.round(v)) },
  bsr:     { label: '小类BSR',  fmt: v => '#' + Math.round(v).toLocaleString(), tick: v => v >= 10000 ? (v / 1000).toFixed(0) + 'k' : String(Math.round(v)) },
  stock:   { label: '库存',     fmt: v => v + ' 件', tick: v => v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(Math.round(v)) }
};
/* 曲线视图的商品简图：当天记录优先，近 14 天历史兜底，最后才用商品清单里的图 */
function chartProductImage(p) {
  const img = (todayData()[p.asin] || {}).image || p.image;
  if (img) return img;
  for (const d of dates.slice(-14).reverse()) {
    const r = (historyData[d] || {})[p.asin];
    if (r && r.image) return r.image;
  }
  return '';
}
function chartImgHtml(img, cls) {
  return img
    ? `<img class="pimg ${cls}" src="${esc(img)}" referrerpolicy="no-referrer" onerror="this.outerHTML='<div class=\\'pimg-ph ${cls}\\'>无图</div>'">`
    : `<div class="pimg-ph ${cls}">无图</div>`;
}

/* 取某个商品某天的指标值；取不到就返回 null（曲线断开，绝不补零） */
function chartValue(metric, r) {
  if (!r || r.ok === false) return null;
  switch (metric) {
    case 'price':   return r.priceVoided ? null : (r.price != null ? r.price : null);
    case 'rating':  return r.rating != null ? r.rating : null;
    case 'reviews': return r.reviews != null ? r.reviews : null;
    case 'bsr':     return r.bsrSmall && r.bsrSmall.rank != null ? r.bsrSmall.rank : null;
    case 'stock': {
      /* 只画可确定数量的真实库存：限购是购买上限、不是库存，绝不能画进库存曲线；
         ≥999 是下界值，画成实心点会误导，同样排除。 */
      const s = r.stock || {};
      return s.kind === 'stock' && s.qty != null && !s.ge ? s.qty : null;
    }
    default: return null;
  }
}

function svgChart(series, ds, opts) {
  const W = opts.width, H = opts.height;
  const pad = opts.pad || { t: 12, r: 12, b: 24, l: 48 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const step = ds.length > 1 ? iw / (ds.length - 1) : 0;
  const x = i => ds.length > 1 ? pad.l + i * step : pad.l + iw / 2;
  const vals = [];
  for (const s of series) for (const v of s.values) if (v != null) vals.push(v);
  if (!vals.length || !ds.length) return { html: '<div class="chart-empty">该指标在所选日期内暂无数据</div>', geom: null };
  const vmin = Math.min(...vals), vmax = Math.max(...vals);
  const span = vmax - vmin || (Math.abs(vmax) * 0.2 || 1);
  let lo = vmin - span * 0.12, hi = vmax + span * 0.12;
  if (lo < 0 && vmin >= 0) lo = 0;
  const y = v => pad.t + ih - (v - lo) / (hi - lo) * ih;
  const m = CHART_METRICS[chartMetric];
  let out = `<div class="chart-wrap"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">`;
  for (let i = 0; i <= 4; i++) {
    const v = lo + (hi - lo) * i / 4, yy = y(v);
    out += `<line x1="${pad.l}" y1="${yy.toFixed(1)}" x2="${W - pad.r}" y2="${yy.toFixed(1)}" stroke="#e8eeec" stroke-width="1"/>`
      + `<text x="${pad.l - 6}" y="${(yy + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#7b8a86" font-family="Consolas,monospace">${m.tick(v)}</text>`;
  }
  const nLab = Math.min(5, ds.length), seen = new Set();
  for (let k = 0; k < nLab; k++) {
    const i = nLab === 1 ? 0 : Math.round(k * (ds.length - 1) / (nLab - 1));
    if (seen.has(i)) continue; seen.add(i);
    out += `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : (i === ds.length - 1 ? 'end' : 'middle')}" font-size="10" fill="#7b8a86" font-family="Consolas,monospace">${ds[i].slice(5).replace('-', '/')}</text>`;
  }
  for (const s of series) {
    let d = '', pen = false;
    s.values.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      d += (pen ? ' L' : ' M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1);
      pen = true;
    });
    if (d) out += `<path d="${d.trim()}" fill="none" stroke="${s.color}" stroke-width="${opts.thick || 2}" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (opts.dots !== false) {
      s.values.forEach((v, i) => {
        if (v == null) return;
        out += `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${opts.dotR || 2.3}" fill="${s.color}" stroke="#fff" stroke-width=".7"><title>${esc(ds[i] + ' · ' + s.name + ' · ' + m.fmt(v))}</title></circle>`;
      });
    }
  }
  if (opts.crosshair) {
    out += `<g class="chart-cross" style="display:none"><line x1="0" y1="${pad.t}" x2="0" y2="${H - pad.b}"/></g>`
      + `<rect class="chart-hit" x="${pad.l}" y="${pad.t}" width="${iw}" height="${ih}"/>`;
  }
  out += '</svg><div class="chart-tip hidden"></div></div>';
  return { html: out, geom: { W, H, pad, x, step, ds } };
}

function bindChartHover(wrap, series, geom) {
  if (!geom) return;
  const hit = wrap.querySelector('.chart-hit'), cross = wrap.querySelector('.chart-cross'), tip = wrap.querySelector('.chart-tip');
  if (!hit) return;
  const m = CHART_METRICS[chartMetric];
  hit.addEventListener('mousemove', e => {
    const rect = hit.getBoundingClientRect();
    if (!rect.width) return;
    const scale = rect.width / geom.W;
    const mx = (e.clientX - rect.left) / scale;
    const idx = geom.step > 0 ? Math.max(0, Math.min(geom.ds.length - 1, Math.round((mx - geom.pad.l) / geom.step))) : 0;
    const cx = geom.x(idx);
    cross.querySelector('line').setAttribute('x1', cx);
    cross.querySelector('line').setAttribute('x2', cx);
    cross.style.display = '';
    const items = series.map(s => ({ name: s.name, color: s.color, img: s.img, v: s.values[idx] }))
      .filter(t => t.v != null).sort((a, b) => b.v - a.v);
    tip.innerHTML = `<div class="ct-date">${geom.ds[idx]}</div>` + (items.length
      ? items.map(t => `<div class="ct-row">${t.img ? `<img class="ct-img" src="${esc(t.img)}" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : ''}<i style="background:${t.color}"></i><span>${esc(t.name)}</span><b>${m.fmt(t.v)}</b></div>`).join('')
      : '<div class="ct-row">当天无数据</div>');
    tip.classList.remove('hidden');
    tip.style.left = Math.min(Math.max(6, cx * scale + 12), Math.max(6, rect.width - 215)) + 'px';
    tip.style.top = '6px';
  });
  hit.addEventListener('mouseleave', () => { cross.style.display = 'none'; tip.classList.add('hidden'); });
}

function chartFootnote() {
  const ds = dates.slice(-histRange);
  let s = `<b>口径：</b>「${CHART_METRICS[chartMetric].label}」· ${ds.length} 天（${ds[0]} ~ ${ds[ds.length - 1]}）· 断点 = 当天无记录 / 采集失败 / 该指标未取到，不补零、不插值。`;
  if (chartMetric === 'stock') s += ' <b>「库存」只画可确定数量的真实库存；限购是购买上限、不是库存，不画进来；≥999 为下界值也不画。</b>';
  else if (chartMetric === 'price') s += ' 已作废的异常价格不画。';
  return s;
}

function renderHistoryChart() {
  const ds = dates.slice(-histRange);
  const box = $('historyChart');
  if (!ds.length) { box.innerHTML = '<div class="chart-empty">还没有历史数据</div>'; return; }
  const m = CHART_METRICS[chartMetric] || CHART_METRICS.price;
  const list = products.filter(p => chartScope === 'all' || (chartScope === 'own' ? p.type === 'own' : p.type === 'compete'));
  const allSeries = list.map((p, i) => ({
    asin: p.asin, name: p.name || p.asin, own: p.type === 'own',
    img: chartProductImage(p),
    color: CHART_COLORS[i % CHART_COLORS.length],
    values: ds.map(d => chartValue(chartMetric, (historyData[d] || {})[p.asin]))
  }));
  const valid = new Set(list.map(p => p.asin));
  compareAsins = compareAsins.filter(a => valid.has(a));
  const picked = compareAsins.map(a => allSeries.find(s => s.asin === a)).filter(Boolean);

  let html = '', bigGeom = null;
  html += `<div class="chart-panel"><div class="chart-panel-head">`
    + `<span class="chart-panel-title">叠加对比</span>`
    + `<span class="chart-panel-tip">点下方商品卡片的「＋ 对比」把曲线加到同一张图里（最多 6 条），鼠标移到图上可看当天所有数值</span>`
    + (picked.length ? `<span class="spacer"></span><button type="button" class="btn-mini" id="btnClearCompare">清空对比</button>` : '')
    + `</div>`;
  if (picked.length) {
    const W = Math.max(640, Math.min(1200, histAvailableWidth() - 24));
    const res = svgChart(picked, ds, { width: W, height: 260, pad: { t: 14, r: 16, b: 26, l: 54 }, crosshair: true, thick: 2.2, dotR: 2.6 });
    bigGeom = res.geom;
    html += res.html
      + `<div class="chart-legend">` + picked.map(s => `<button type="button" class="chart-legend-chip" data-rmasin="${esc(s.asin)}">${chartImgHtml(s.img, 'chart-legend-img')}<i style="background:${s.color}"></i>${esc(s.name)}<b>×</b></button>`).join('') + `</div>`
      + `<div class="chart-footnote">${chartFootnote()}</div>`;
  } else {
    html += `<div class="chart-empty">还没有选择对比商品 —— 点下面任意商品卡片的「＋ 对比」即可叠加多条曲线</div>`;
  }
  html += `</div>`;

  const withData = allSeries.filter(s => s.values.some(v => v != null));
  html += `<div class="chart-panel"><div class="chart-panel-head"><span class="chart-panel-title">单品趋势</span>`
    + `<span class="chart-panel-tip">按「${m.label}」显示 ${withData.length} 个商品，右侧为该指标最新值及相对首日的变化</span></div>`;
  if (!withData.length) html += `<div class="chart-empty">该指标在所选日期内暂无数据</div>`;
  else {
    html += `<div class="chart-grid">`;
    for (const s of withData) {
      const first = s.values.find(v => v != null), last = [...s.values].reverse().find(v => v != null);
      let dCls = 'flat', dTxt = '';
      if (first != null && last != null && first !== last) {
        if (chartMetric === 'rating') { dTxt = (last > first ? '+' : '') + (last - first).toFixed(1); }
        else { const pct = (last - first) / Math.abs(first) * 100; dTxt = (pct > 0 ? '+' : '') + pct.toFixed(1) + '%'; }
        dCls = last > first ? 'up' : 'down';
      }
      const on = compareAsins.includes(s.asin);
      const cr = svgChart([s], ds, { width: 340, height: 96, pad: { t: 8, r: 8, b: 20, l: 44 }, thick: 1.8, dotR: 1.8 });
      html += `<div class="chart-card"><div class="chart-card-head">`
        + chartImgHtml(s.img, 'chart-card-img')
        + `<div style="flex:1;min-width:0"><div class="chart-card-name" title="${esc(s.name)}">${esc(s.name)}</div>`
        + `<div class="chart-card-meta">${esc(s.asin)} · ${s.own ? '自有' : '竞品'}</div></div>`
        + `<div style="text-align:right"><span class="chart-card-val">${last != null ? m.fmt(last) : '—'}</span>${dTxt ? `<span class="chart-card-delta ${dCls}">${dTxt}</span>` : ''}</div>`
        + `<button type="button" class="chart-cmp-btn${on ? ' on' : ''}" data-cmpasin="${esc(s.asin)}">${on ? '✓ 已对比' : '＋ 对比'}</button>`
        + `</div>${cr.html}</div>`;
    }
    html += `</div>`;
  }
  html += `<div class="chart-footnote">${chartFootnote()}</div></div>`;
  box.innerHTML = html;

  if (picked.length) {
    const wrap = box.querySelector('.chart-wrap');
    if (wrap) bindChartHover(wrap, picked, bigGeom);
    box.querySelectorAll('[data-rmasin]').forEach(b => b.onclick = () => {
      compareAsins = compareAsins.filter(a => a !== b.dataset.rmasin); renderHistoryChart();
    });
    const clr = $('btnClearCompare'); if (clr) clr.onclick = () => { compareAsins = []; renderHistoryChart(); };
  }
  box.querySelectorAll('[data-cmpasin]').forEach(b => b.onclick = () => {
    const a = b.dataset.cmpasin;
    if (compareAsins.includes(a)) compareAsins = compareAsins.filter(x => x !== a);
    else { if (compareAsins.length >= 6) compareAsins.shift(); compareAsins.push(a); }
    renderHistoryChart();
  });
}

function renderProducts() {
  let html = `<table><thead><tr><th style="min-width:260px">商品</th><th>ASIN</th><th>店铺</th><th>类型</th><th>关联自有</th><th>预期价区间</th><th>操作</th></tr></thead><tbody>`;
  for (const p of products) {
    const parent = products.find(x => x.id === p.parentId);
    const rng = (p.priceMin != null || p.priceMax != null)
      ? `${p.priceMin != null ? '$' + p.priceMin : ''} ~ ${p.priceMax != null ? '$' + p.priceMax : ''}`
      : '—';
    html += `<tr><td>${productCell(p)}</td><td class="mono">${esc(p.asin)}</td><td>${esc(p.shop || '')}</td>
      <td>${p.type === 'own' ? '<span class="badge badge-ok">自有</span>' : '<span class="badge badge-none">竞品</span>'}</td>
      <td>${parent ? esc(parent.name) : '—'}</td>
      <td class="mono pmeta">${esc(rng)}</td>
      <td class="nowrap">
        <button class="btn-mini" data-pedit="${esc(p.id)}">编辑</button>
        <button class="btn-mini btn-danger" data-pdel="${esc(p.id)}">删除</button>
      </td></tr>`;
  }
  html += '</tbody></table>';
  $('productsTable').innerHTML = html;
  $('productsTable').querySelectorAll('[data-pedit]').forEach(b => b.onclick = () => openProductModal(b.dataset.pedit));
  $('productsTable').querySelectorAll('[data-pdel]').forEach(b => b.onclick = () => deleteProduct(b.dataset.pdel));
}

/* ==================== 商品管理（直连 GitHub 写入 products.json） ==================== */
const TOKEN_KEY = 'tracker_gh_token';
const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
const GH_READY = () => !!(GH.owner && GH.repo);

function ghMsg(text, kind) {
  const el = $('ghMsg');
  el.className = 'gh-msg ' + (kind || '');
  el.textContent = text || '';
}

async function ghFetch(path, opts = {}) {
  const res = await fetch(`https://api.github.com/repos/${GH.owner}/${GH.repo}/${path}`, Object.assign({}, opts, {
    headers: Object.assign({
      Authorization: 'Bearer ' + getToken(),
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }, opts.headers || {})
  }));
  const txt = await res.text();
  let data = null;
  try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = txt; }
  if (!res.ok) {
    const err = new Error((data && data.message) || ('HTTP ' + res.status));
    err.status = res.status;
    throw err;
  }
  return data;
}

const b64enc = str => {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const b64dec = b64 => {
  const bin = atob(String(b64).replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
};

async function ghLoadProducts() {
  const cur = await ghFetch(`contents/${GH.file}?ref=${GH.branch}&_=${Date.now()}`);
  return { list: JSON.parse(b64dec(cur.content)), sha: cur.sha };
}

/* 先拉最新文件，再在最新文件上做改动，避免覆盖别处的修改 */
async function commitProducts(mutate, message) {
  if (!GH_READY()) throw new Error('无法识别仓库地址，请通过 GitHub Pages 网址打开本页');
  if (!getToken()) throw new Error('还没填 GitHub 令牌，请先在上方「令牌」区填写并保存');
  const { list, sha } = await ghLoadProducts();
  if (!Array.isArray(list)) throw new Error('仓库里的 products.json 格式不对（不是数组）');
  mutate(list);
  await ghFetch(`contents/${GH.file}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message, branch: GH.branch, sha,
      content: b64enc(JSON.stringify(list, null, 2) + '\n')
    })
  });
  products = list;
}

async function ghDispatchCollect() {
  await ghFetch(`actions/workflows/${GH.workflow}/dispatches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: GH.branch })
  });
}

function renderTokenBox() {
  const box = $('ghTokenBox');
  if (!GH_READY()) {
    box.className = 'gh-box';
    box.innerHTML = '⚠️ 当前不是从 GitHub Pages 打开的页面，无法写入仓库。请访问你的线上网址（例如 <span class="mono">https://你的用户名.github.io/仓库名/</span>）后再编辑商品。';
    return;
  }
  const tk = getToken();
  if (tk) {
    box.className = 'gh-box gh-ok';
    box.innerHTML = `<b>✅ 已连接仓库</b> <span class="mono">${esc(GH.owner + '/' + GH.repo)}</span> · 令牌末尾 <span class="mono">…${esc(tk.slice(-4))}</span>
      <div class="gh-row">
        <button class="btn-mini" id="btnTestToken">测试连接</button>
        <button class="btn-mini" id="btnChangeToken">更换令牌</button>
        <button class="btn-mini btn-danger" id="btnClearToken">清除令牌</button>
      </div>`;
    $('btnTestToken').onclick = async () => {
      ghMsg('正在测试令牌…', 'busy');
      try {
        const cur = await ghFetch(`contents/${GH.file}?ref=${GH.branch}&_=${Date.now()}`);
        const n = (JSON.parse(b64dec(cur.content)) || []).length;
        ghMsg(`连接正常，仓库里现在有 ${n} 个商品。`, 'ok');
      } catch (e) {
        ghMsg('连接失败：' + e.message + (e.status === 401 ? '（令牌无效或已过期）' : e.status === 403 ? '（令牌权限不足，需 Contents: Read and write）' : e.status === 404 ? '（仓库/文件路径不对，或令牌没勾这个仓库）' : ''), 'bad');
      }
    };
    $('btnChangeToken').onclick = () => { localStorage.removeItem(TOKEN_KEY); renderTokenBox(); };
    $('btnClearToken').onclick = () => { localStorage.removeItem(TOKEN_KEY); ghMsg('已清除本机保存的令牌。', 'ok'); renderTokenBox(); };
  } else {
    box.className = 'gh-box';
    box.innerHTML = `<b>🔑 首次使用请填写 GitHub 令牌</b>（只保存在你自己这台设备的浏览器里，不会上传到任何服务器）
      <div class="gh-row">
        <input type="password" id="ghTokenInput" placeholder="粘贴 GitHub 令牌（github_pat_… 或 ghp_…）" autocomplete="off">
        <button class="btn-primary" id="btnSaveToken">保存令牌</button>
      </div>
      <p class="pmeta" style="margin:8px 0 0">
        建议用 <b>Fine-grained token</b>，只勾选本仓库，权限给 <span class="mono">Contents: Read and write</span> + <span class="mono">Actions: Read and write</span>，并设置一个到期日。
        生成入口：GitHub → Settings → Developer settings → Personal access tokens。
      </p>`;
    $('btnSaveToken').onclick = () => {
      const v = $('ghTokenInput').value.trim();
      if (!v) { ghMsg('请先粘贴令牌', 'bad'); return; }
      localStorage.setItem(TOKEN_KEY, v);
      ghMsg('令牌已保存在本机浏览器。', 'ok');
      renderTokenBox();
    };
  }
}

/* ---------- 商品新增 / 编辑弹窗 ---------- */
let editingId = null;

function openProductModal(id) {
  editingId = id || null;
  const p = id ? products.find(x => x.id === id) : null;
  $('prodModalTitle').textContent = p ? '编辑商品' : '新增商品';
  $('fAsin').value = p ? p.asin : '';
  $('fAsin').disabled = !!p;
  $('fName').value = p ? (p.name || '') : '';
  $('fShop').value = p ? (p.shop || '') : '';
  $('fType').value = p ? p.type : 'own';
  $('fMin').value = p && p.priceMin != null ? p.priceMin : '';
  $('fMax').value = p && p.priceMax != null ? p.priceMax : '';
  $('prodErr').textContent = '';
  fillParentSelect(p ? p.parentId : '');
  syncParentVisibility();
  $('prodMask').classList.remove('hidden');
  setTimeout(() => { if (!p) $('fAsin').focus(); else $('fName').focus(); }, 30);
}

function fillParentSelect(sel) {
  const owns_ = products.filter(x => x.type === 'own');
  $('fParent').innerHTML = owns_.map(o => `<option value="${esc(o.id)}" ${o.id === sel ? 'selected' : ''}>${esc(o.name || o.asin)}</option>`).join('');
}

function syncParentVisibility() {
  $('wrapParent').classList.toggle('hidden', $('fType').value !== 'compete');
}

function closeProductModal() { $('prodMask').classList.add('hidden'); editingId = null; }

async function saveProduct() {
  const asin = $('fAsin').value.trim().toUpperCase();
  const type = $('fType').value;
  const name = $('fName').value.trim();
  const shop = $('fShop').value.trim();
  const parentId = type === 'compete' ? $('fParent').value : '';
  const minV = $('fMin').value.trim(), maxV = $('fMax').value.trim();
  const id = editingId || (type === 'own' ? 'own_' : 'cmp_') + asin;

  if (!/^[A-Z0-9]{10}$/.test(asin)) { $('prodErr').textContent = 'ASIN 必须是 10 位字母数字'; return; }
  if (type === 'compete' && !parentId) { $('prodErr').textContent = '竞品必须选择一个「关联自有商品」'; return; }
  if (!editingId && products.some(x => x.id === id || x.asin === asin)) { $('prodErr').textContent = '这个 ASIN 已经在清单里了'; return; }

  const item = {
    id, asin, name, shop, type, parentId,
    ...(minV !== '' ? { priceMin: Number(minV) } : {}),
    ...(maxV !== '' ? { priceMax: Number(maxV) } : {})
  };

  const btn = $('btnProdSave');
  btn.disabled = true; btn.textContent = '正在写入仓库…';
  try {
    await commitProducts(list => {
      const i = list.findIndex(x => x.id === id);
      if (i >= 0) list[i] = Object.assign({}, list[i], item);
      else list.push(item);
    }, (editingId ? 'Update product ' : 'Add product ') + asin);
    closeProductModal();
    renderAll();
    ghMsg(`✅ 已保存 ${asin} 到仓库，页面用的是最新清单。`, 'ok');
    if ($('fDispatch').checked) {
      try { await ghDispatchCollect(); ghMsg(`✅ 已保存 ${asin}，并已触发云端采集（约 3–5 分钟后刷新可见数据）。`, 'ok'); }
      catch (e) { ghMsg(`已保存 ${asin}，但触发采集失败：${e.message}（可在 GitHub Actions 页面手动运行）`, 'bad'); }
    }
  } catch (e) {
    $('prodErr').textContent = '写入失败：' + e.message;
  } finally {
    btn.disabled = false; btn.textContent = '保存到仓库';
  }
}

async function deleteProduct(id) {
  const p = products.find(x => x.id === id);
  const asin = p ? p.asin : id.replace(/^(own_|cmp_)/, '');
  const label = p ? (p.name || p.asin) : asin;
  const children = p && p.type === 'own' ? products.filter(x => x.parentId === id) : [];
  const extra = children.length ? `\n\n它下面还有 ${children.length} 个竞品，会一起删除：\n· ` + children.map(c => c.name || c.asin).join('\n· ') : '';
  if (!confirm(`确定删除「${label}」（${asin}）？${extra}\n\n（只影响仓库里的商品清单，已采集的历史数据会保留）`)) return;
  ghMsg('正在写入仓库…', 'busy');
  try {
    await commitProducts(list => {
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].id === id || list[i].parentId === id) list.splice(i, 1);
      }
    }, 'Remove product ' + asin);
    renderAll();
    ghMsg(`✅ 已从仓库删除 ${asin}${children.length ? ' 及其 ' + children.length + ' 个竞品' : ''}。`, 'ok');
  } catch (e) {
    ghMsg('删除失败：' + e.message, 'bad');
  }
}

async function reloadProductsFromRepo() {
  ghMsg('正在从仓库读取…', 'busy');
  try {
    const { list } = await ghLoadProducts();
    products = list;
    renderAll();
    ghMsg(`✅ 已从仓库读取最新清单（${list.length} 个商品）。`, 'ok');
  } catch (e) {
    ghMsg('读取失败：' + e.message, 'bad');
  }
}

function renderFoot() {
  const lr = summary.lastRun;
  $('lastRunInfo').textContent = lr ? `上次采集：${new Date(lr.finishedAt).toLocaleString('zh-CN')}（成功 ${lr.ok}/共 ${lr.total}）` : '尚无采集记录';
}

/* ---------- 导出 CSV ---------- */
$('btnExportCsv').onclick = () => {
  const td = todayData();
  const rows = [['ASIN', '名称', '店铺', '类型', '售价USD', '星级', '评论数', '小类BSR', '小类名', '大类BSR', '库存状态', '库存数量', '判定依据', '状态', '采集时间']];
  for (const p of products) {
    const r = td[p.asin] || {};
    const st = r.stock || {};
    rows.push([p.asin, p.name || '', p.shop || '', p.type === 'own' ? '自有' : '竞品',
      r.price ?? '', r.rating ?? '', r.reviews ?? '',
      r.bsrSmall ? r.bsrSmall.rank : '', r.bsrSmall ? r.bsrSmall.label : '', r.bsrLarge ? r.bsrLarge.rank : '',
      st.kind || '', st.qty ?? '', st.basis || '', r.ok ? '正常' : (r.captcha ? '验证码' : (r.error || '未采集')), r.fetchedAt || '']);
  }
  const csv = '\uFEFF' + rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `amazon-${todayKey}.csv`;
  a.click();
};

/* ---------- 交互 ---------- */
function activateTab(name) {
  const t = document.querySelector(`.tab[data-tab="${name}"]`);
  if (!t) return;
  document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
  t.classList.add('active');
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
  $('tab-' + name).classList.remove('hidden');
  if (name === 'history') setHistView(histView);   // 显示后再量一次宽度，让日期列撑满
}
document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  activateTab(t.dataset.tab);
  history.replaceState(null, '', '#' + t.dataset.tab);
});
window.addEventListener('hashchange', () => activateTab((location.hash || '#today').slice(1)));
$('statusFilter').onchange = e => { curStatus = e.target.value; renderToday(); };
$('histRange').onchange = e => { histRange = Number(e.target.value); renderHistory(); };
$('btnExpandAll').onclick = () => { owns().forEach(o => expanded.add(o.id)); renderToday(); };
$('btnCollapseAll').onclick = () => { expanded.clear(); renderToday(); };
$('btnExpandAll2').onclick = () => { owns().forEach(o => histExpanded.add(o.id)); renderHistory(); };
$('btnCollapseAll2').onclick = () => { histExpanded.clear(); renderHistory(); };

/* 历史对比：表格 / 曲线视图切换（状态记在浏览器，刷新后保持） */
function setHistView(v) {
  histView = v === 'chart' ? 'chart' : 'table';
  try { localStorage.setItem('tracker_hist_view', histView); } catch (e) {}
  $('histViewSeg').querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.hview === histView));
  $('histChartControls').classList.toggle('hidden', histView !== 'chart');
  $('historyChart').classList.toggle('hidden', histView !== 'chart');
  $('historyTable').classList.toggle('hidden', histView === 'chart');
  $('historyLegend').classList.toggle('hidden', histView === 'chart');
  $('btnExpandAll2').classList.toggle('hidden', histView === 'chart');
  $('btnCollapseAll2').classList.toggle('hidden', histView === 'chart');
  renderHistory();
}
$('histViewSeg').querySelectorAll('.seg-btn').forEach(b => b.onclick = () => setHistView(b.dataset.hview));
$('chartMetricSeg').querySelectorAll('.seg-btn').forEach(b => b.onclick = () => {
  chartMetric = b.dataset.cmetric;
  try { localStorage.setItem('tracker_chart_metric', chartMetric); } catch (e) {}
  $('chartMetricSeg').querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('active', x === b));
  renderHistoryChart();
});
$('chartScopeSeg').querySelectorAll('.seg-btn').forEach(b => b.onclick = () => {
  chartScope = b.dataset.cscope;
  try { localStorage.setItem('tracker_chart_scope', chartScope); } catch (e) {}
  $('chartScopeSeg').querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('active', x === b));
  renderHistoryChart();
});

/* 商品管理 */
$('btnAddProduct').onclick = () => openProductModal(null);
$('btnReloadProducts').onclick = reloadProductsFromRepo;
$('fType').onchange = syncParentVisibility;
$('btnProdCancel').onclick = closeProductModal;
$('btnProdSave').onclick = saveProduct;
$('prodMask').addEventListener('click', e => { if (e.target === $('prodMask')) closeProductModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('prodMask').classList.contains('hidden')) closeProductModal(); });

let rsTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(rsTimer);
  rsTimer = setTimeout(() => { if (!$('tab-history').classList.contains('hidden')) renderHistory(); }, 180);
});

/* 恢复上次选中的指标 / 商品范围（视图切换由 activateTab 统一应用） */
$('chartMetricSeg').querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.cmetric === chartMetric));
$('chartScopeSeg').querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.cscope === chartScope));

if (checkGate()) boot();
