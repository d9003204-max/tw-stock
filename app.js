// 股票分析 PWA
const VERSION = "1.2.0";
const REPO = "d9003204-max/tw-stock";
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const KIND = { buy: "b-buy", hold: "b-hold", wait: "b-wait", sell: "b-sell" };
const ACTION_KIND = { "買進": "buy", "分批買進": "buy", "加碼": "buy", "續抱": "hold", "持有": "hold", "觀望": "wait", "等待": "wait", "減碼": "sell", "賣出": "sell", "停損": "sell" };
const SIGNAL_KIND = { "偏多": "buy", "中性偏多": "hold", "中性": "wait", "中性偏空": "wait", "偏空": "sell" };

let DATA = null, ADV = null, MKT = null, cur = null, range = 90;
const holds = load("st_hold", {});

function load(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }
function store(k, v) { localStorage.setItem(k, JSON.stringify(v)); }
function fmt(n, d = 2) { return n == null || isNaN(n) ? "—" : Number(n).toLocaleString("zh-TW", { minimumFractionDigits: d, maximumFractionDigits: d }); }
function px(n) { if (n == null) return "—"; const d = n < 10 ? 2 : n < 50 ? 2 : n < 100 ? 1 : n < 1000 ? 1 : 0; return fmt(n, Number.isInteger(n) && n >= 100 ? 0 : d).replace(/\.0$/, ""); }
function cls(x) { return x > 0 ? "up" : x < 0 ? "down" : "flat"; }
function sgn(x, d = 2) { return x == null ? "—" : (x > 0 ? "+" : "") + fmt(x, d); }
function lots(sh) { return sh == null ? "—" : (sh / 1000 >= 0 ? "+" : "") + Math.round(sh / 1000).toLocaleString("zh-TW") + " 張"; }
function toast(t) { const el = $("#toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 2200); }
function md(d) { return d ? d.slice(5).replace("-", "/") : ""; }

async function getJSON(u) {
  const r = await fetch(u + "?t=" + Date.now(), { cache: "no-store" });
  if (!r.ok) throw new Error(r.status);
  return r.json();
}

function setupFont() {
  const btns = document.querySelectorAll(".fs button");
  const apply = fs => {
    if (fs === "m") delete document.documentElement.dataset.fs; else document.documentElement.dataset.fs = fs;
    btns.forEach(b => b.classList.toggle("on", b.dataset.fs === fs));
  };
  apply(load("st_fs", "m"));
  btns.forEach(b => b.onclick = () => { store("st_fs", b.dataset.fs); apply(b.dataset.fs); if (cur && $("#chart")) drawChart(); });
}

async function init() {
  setupFont();
  try {
    [DATA, ADV, MKT] = await Promise.all([getJSON("data/stocks.json"), getJSON("data/advice.json").catch(() => null), getJSON("data/market.json").then(indexMarket).catch(() => null)]);
  } catch (e) {
    $("#main").innerHTML = `<div class="empty">資料載入失敗，請檢查網路後重新整理。</div>`;
    $("#sub").textContent = "";
    return;
  }
  renderMarket();
  window.addEventListener("popstate", route);
  let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => cur && $("#chart") && drawChart(), 150); });
  $("#back").onclick = () => history.length > 1 ? history.back() : go("");
  route();
}

function go(code) { history.pushState(null, "", code ? "?s=" + code : location.pathname); route(); }
function route() {
  const code = new URLSearchParams(location.search).get("s");
  const s = code && DATA.stocks.find(x => x.code === code);
  if (s) renderDetail(s);
  else if (code && MKT?.map[code]) renderLive(code);
  else renderList();
  scrollTo(0, 0);
}

// ---------------------------------------------------------------- 搜尋任一股票
function indexMarket(m) {
  const f = m.fields, map = {};
  for (const r of m.rows) { const o = {}; f.forEach((k, i) => o[k] = r[i]); o.market = o.otc ? "tpex" : "twse"; map[o.code] = o; }
  return { ...m, map, list: Object.values(map) };
}
const inWatch = code => DATA.stocks.some(x => x.code === code);
function searchStocks(q) {
  q = q.trim().toUpperCase(); if (!q || !MKT) return [];
  const rank = o => (o.code === q ? 0 : o.name.toUpperCase() === q ? 1 : o.code.startsWith(q) ? 2 : o.name.toUpperCase().startsWith(q) ? 3 : 4) - (inWatch(o.code) ? 0.5 : 0);
  return MKT.list.filter(o => o.code.startsWith(q) || o.name.toUpperCase().includes(q))
    .sort((a, b) => rank(a) - rank(b) || a.code.localeCompare(b.code)).slice(0, 8);
}
function pushRecent(code) { const r = load("st_recent", []).filter(c => c !== code); r.unshift(code); store("st_recent", r.slice(0, 8)); }

function searchCard() {
  const recent = load("st_recent", []).filter(c => MKT?.map[c]);
  return `<div class="card pad search">
    <h2>查詢任一股票 <small>輸入代號或名稱</small></h2>
    <div class="sbox"><input id="q" type="search" inputmode="search" autocomplete="off" enterkeyhint="search" placeholder="例如 2330 或 台積電" aria-label="股票代號或名稱"${MKT ? "" : " disabled"}></div>
    <div id="sugg" class="sugg" role="listbox" hidden></div>
    ${recent.length ? `<div class="chips"><span class="note">最近查詢</span>${recent.map(c => `<button class="chip" data-code="${c}">${esc(MKT.map[c].name)} ${c}</button>`).join("")}</div>` : ""}
    ${MKT ? "" : `<p class="note">全市場資料載入失敗，請稍後重新整理。</p>`}
  </div>`;
}
function bindSearch() {
  const q = $("#q"), box = $("#sugg"); if (!q) return;
  let hits = [];
  const draw = () => {
    hits = searchStocks(q.value);
    box.hidden = !q.value.trim();
    box.innerHTML = hits.length ? hits.map(o => `<button class="sg" data-code="${o.code}" role="option"><b>${esc(o.name)}</b> <span class="num">${o.code}</span><small>${o.market === "tpex" ? "上櫃" : "上市"}${inWatch(o.code) ? "・觀察清單" : ""}</small><span class="num ${cls(o.chg)}">${o.close != null ? px(o.close) : "—"}</span></button>`).join("")
      : `<div class="note" style="padding:.5rem .25rem">找不到「${esc(q.value.trim())}」，請確認代號或名稱。</div>`;
    box.querySelectorAll(".sg").forEach(b => b.onclick = () => openStock(b.dataset.code));
  };
  q.addEventListener("input", draw);
  q.addEventListener("keydown", e => { if (e.key === "Enter" && (hits = searchStocks(q.value)).length) { e.preventDefault(); openStock(hits[0].code); } });
  document.querySelectorAll(".chip").forEach(b => b.onclick = () => openStock(b.dataset.code));
}
function openStock(code) { pushRecent(code); go(code); }

// 上市股票：瀏覽器直接向證交所抓日K（證交所允許跨站讀取），快取在手機裡
async function twseMonth(code, ym) {
  const url = `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${ym}01&stockNo=${code}&response=json`;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, { cache: "no-store" });
      if (r.ok) {
        const j = await r.json(), out = [];
        if (j.stat !== "OK") return out;
        const n = x => { x = String(x ?? "").replace(/[,+Xx]/g, "").trim(); return x === "" || /^-+$/.test(x) || isNaN(+x) ? null : +x; };
        for (const row of j.data || []) {
          const c = n(row[6]); if (c == null) continue;
          const [y, m, d] = row[0].split("/");
          out.push([`${+y + 1911}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`, n(row[3]) ?? c, n(row[4]) ?? c, n(row[5]) ?? c, c, n(row[1]) || 0, n(row[7])]);
        }
        return out;
      }
    } catch (e) { /* 被暫時限制或網路中斷，稍後重試 */ }
    await new Promise(r => setTimeout(r, 4000));
  }
  return null;
}
async function twseHistory(code, onStep) {
  const key = "st_h_" + code, c = load(key, { bars: [], done: [] });
  const now = new Date(Date.now() + 8 * 3600e3), months = [];
  for (let i = 7; i >= 0; i--) { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)); months.push(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`); }
  const fresh = months.slice(-2), todo = months.filter(m => !c.done.includes(m) || fresh.includes(m));
  const bars = Object.fromEntries(c.bars.map(b => [b[0], b]));
  let k = 0, failed = 0;
  for (const m of todo) {
    onStep?.(++k, todo.length);
    if (k > 1) await new Promise(r => setTimeout(r, 1300));  // 證交所對頻繁查詢會暫時封鎖，查慢一點
    const got = await twseMonth(code, m);
    if (got === null) { failed++; continue; }
    got.forEach(b => bars[b[0]] = b);
    if (m !== months.at(-1) && !c.done.includes(m)) c.done.push(m);  // 本月還會變動，不標記完成
  }
  const out = Object.keys(bars).sort().filter(d => d >= `${months[0].slice(0, 4)}-${months[0].slice(4)}-01`).map(d => bars[d]);
  try {
    store(key, { bars: out, done: c.done.filter(m => months.includes(m)), at: Date.now() });
    const keys = Object.keys(localStorage).filter(x => x.startsWith("st_h_"));  // 最多快取 15 檔
    if (keys.length > 15) keys.map(x => [x, load(x, {}).at || 0]).sort((a, b) => a[1] - b[1]).slice(0, keys.length - 15).forEach(([x]) => localStorage.removeItem(x));
  } catch (e) { /* 空間不足就不快取 */ }
  return { bars: out, failed };
}

async function renderLive(code) {
  const o = MKT.map[code];
  cur = null;
  $("#title").textContent = `${o.name} ${code}`;
  $("#back").hidden = false;
  $("#sub").innerHTML = `<span class="num ${cls(o.chg)}" style="font-size:1.05rem;font-weight:700">${px(o.close)} ${sgn(o.chg, o.close < 100 ? 2 : 1)}（${sgn(o.pct)}%）</span> · ${md(MKT.quoteDate?.[o.market])} 收盤 · ${esc(o.industry || (o.market === "tpex" ? "上櫃" : "上市"))}`;
  const fund = { pe: o.pe, pb: o.pb, yield: o.yield, revMonth: o.revMonth, revYoy: o.revYoy, revMom: o.revMom, revCumYoy: o.revCumYoy, industry: o.industry };
  const inst = MKT.instDays?.length ? { f5: o.f5, t5: o.t5, d5: o.d5 } : null;
  if (o.market === "tpex") return renderBasic(o, fund, inst);
  $("#main").innerHTML = `<div class="card pad"><h2>正在分析 ${esc(o.name)}…</h2><p class="note" id="prog">向證交所下載近 8 個月日K（為避免被限制，每次間隔約 1 秒）</p><div class="bar"><i id="pbar" style="width:5%"></i></div></div>`;
  const { bars, failed } = await twseHistory(code, (k, n) => { const p = $("#prog"), b = $("#pbar"); if (p) p.textContent = `向證交所下載日K：第 ${k}／${n} 個月`; if (b) b.style.width = (k / n * 100) + "%"; });
  if (new URLSearchParams(location.search).get("s") !== code) return;  // 使用者已離開
  if (bars.length < 30) {
    $("#main").innerHTML = `<div class="card pad"><h2>暫時無法取得 ${esc(o.name)} 的歷史股價</h2><p>證交所可能暫時限制了查詢次數，請過 1～2 分鐘再試。</p><button class="btn" id="retry">再試一次</button></div>` + requestCard(o, true);
    $("#retry").onclick = () => renderLive(code); bindRequest(); return;
  }
  const s = StockAnalysis.analyze({ code, name: o.name, market: "twse" }, bars, inst, fund, DATA.market);
  if (failed) s.warnings.unshift(`有 ${failed} 個月的資料暫時下載失敗，指標可能不完整；稍後重新打開會再補抓`);
  renderDetail(s);
}

function renderBasic(o, fund, inst) {
  const F = fund;
  $("#main").innerHTML = `
    <div class="card pad verdict v-wait">
      <h2>上櫃股票：目前只有基本資料</h2>
      <p>櫃買中心不開放手機直接下載歷史股價，所以沒辦法在 App 裡即時算技術指標和走勢圖。</p>
      <p class="note" style="color:var(--ink)">按下面的「請 Claude 分析」，下一個交易日傍晚會把它加入觀察清單，之後每天都有走勢圖、參考價位和 Claude 的判斷。</p>
    </div>
    ${requestCard(o, true)}
    <div class="card pad"><h2>今日行情</h2><div class="kv">
      <div><span>收盤</span><b class="num ${cls(o.chg)}">${px(o.close)}</b></div>
      <div><span>漲跌</span><b class="num ${cls(o.chg)}">${sgn(o.chg, o.close < 100 ? 2 : 1)}（${sgn(o.pct)}%）</b></div>
      <div><span>成交量</span><b class="num">${fmt(Math.round(o.vol / 1000), 0)} 張</b></div>
    </div></div>
    ${inst ? `<div class="card pad"><h2>三大法人 <small>近 ${MKT.instDays.length} 個交易日合計，單位：張</small></h2><div class="kv">
      <div><span>外資</span><b class="num ${cls(o.f5)}">${lots(o.f5)}</b></div>
      <div><span>投信</span><b class="num ${cls(o.t5)}">${lots(o.t5)}</b></div>
      <div><span>自營商</span><b class="num ${cls(o.d5)}">${lots(o.d5)}</b></div></div></div>` : ""}
    ${fundCard(F)}`;
  bindRequest();
}

function issueUrl(kind, o) {
  const title = `${kind} ${o.code} ${o.name}`;
  const body = kind === "分析"
    ? `請 Claude 分析這檔股票，並加入觀察清單。\n\n（由股票分析 App 送出；每個交易日 17:53 處理，處理完會在這裡回覆並關閉。）`
    : `請把這檔股票從觀察清單移除。\n\n（由股票分析 App 送出；每個交易日 17:53 處理。）`;
  return `https://github.com/${REPO}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}
function requestCard(o, show) {
  if (!show) return "";
  return `<div class="card pad req">
    <h2>想要 Claude 的判斷？</h2>
    <p class="note" style="color:var(--ink)">按下去會開啟 GitHub 的申請頁（需要登入 GitHub），按「Submit new issue」送出即可。每個交易日 17:53 我會把它加入觀察清單，寫好何時買、何時賣、停損價，之後每天更新。</p>
    <a class="btn" href="${issueUrl("分析", o)}" target="_blank" rel="noopener">請 Claude 分析 ${esc(o.name)}</a>
    <p class="note" style="margin:.5rem 0 0">申請內容會公開在 GitHub 上（這個 repo 是公開的）。</p>
  </div>`;
}
function bindRequest() {}

function advOf(code) { return ADV?.stocks?.[code]; }
function kindOf(s) {
  const a = advOf(s.code);
  if (a) return a.kind || ACTION_KIND[a.action] || "wait";
  return SIGNAL_KIND[s.signal] || "wait";
}
function stale() { return ADV && ADV.dataDate && ADV.dataDate < DATA.dataDate; }

function renderMarket() {
  const m = DATA.market || {};
  const one = (k, name) => {
    const x = m[k]; if (!x) return "";
    return `<div>${name} · ${esc(x.state)}<b class="num">${fmt(x.close)} <span class="p ${cls(x.chg)}">${sgn(x.pct)}%</span></b></div>`;
  };
  $("#mkt").innerHTML = one("taiex", "加權指數") + one("otc", "櫃買指數");
}

function subline() {
  let t = `收盤資料 ${md(DATA.dataDate)}`;
  if (ADV) t += ` · Claude 判斷 ${md(ADV.dataDate || ADV.date)}${stale() ? "（尚未更新到最新收盤）" : ""}`;
  return t;
}

function holdLine(s) {
  const h = holds[s.code];
  if (!h || !h.cost || !h.lots) return "";
  const pl = (s.last.close - h.cost) * h.lots * 1000, pct = (s.last.close / h.cost - 1) * 100;
  return `<div class="mine"><span>持有 ${fmt(h.lots, h.lots % 1 ? 3 : 0)} 張 · 成本 ${px(h.cost)}</span><span class="num ${cls(pl)}">${sgn(Math.round(pl), 0)} 元（${sgn(pct)}%）</span></div>`;
}

function renderList() {
  $("#title").textContent = "股票分析";
  $("#back").hidden = true;
  $("#sub").textContent = subline();
  const ov = ADV?.overview?.length ? `<div class="card pad overview"><h2>Claude 今日總評 <small>${md(ADV.dataDate || ADV.date)} 收盤後</small></h2>${ADV.overview.map(p => `<p>${esc(p)}</p>`).join("")}</div>` : "";
  const order = { buy: 0, hold: 1, wait: 2, sell: 3 };
  const list = [...DATA.stocks].sort((a, b) => (holds[b.code]?.lots ? 1 : 0) - (holds[a.code]?.lots ? 1 : 0) || order[kindOf(a)] - order[kindOf(b)] || b.score - a.score);
  $("#main").innerHTML = searchCard() + ov + list.map(s => {
    const a = advOf(s.code), k = kindOf(s);
    const label = a?.action || s.signal;
    const pos = Math.max(0, Math.min(100, 50 + s.score / 12 * 50));
    return `<div class="card">
      <button class="row" data-code="${s.code}">
        <div class="nm"><b>${esc(s.name)}</b><small>${s.code} ${s.market === "tpex" ? "上櫃" : "上市"}</small>
          <div style="margin-top:4px"><span class="badge ${KIND[k]}">${esc(label)}</span></div></div>
        <div class="px num"><b class="${cls(s.last.chg)}">${px(s.last.close)}</b><small class="${cls(s.last.chg)}">${sgn(s.last.chg, s.last.close < 100 ? 2 : 1)}（${sgn(s.last.pct)}%）</small>
          <div class="meter" title="程式評分 ${s.score}"><i style="left:${pos}%"></i></div></div>
      </button>
      ${a?.summary ? `<div class="sum"><p>${esc(a.summary)}</p></div>` : `<div class="sum"><p>程式評分 ${sgn(s.score, 0)}（${esc(s.signal)}）· ${esc(s.levels.plan)}</p></div>`}
      ${holdLine(s)}
    </div>`;
  }).join("");
  document.querySelectorAll(".row").forEach(b => b.onclick = () => go(b.dataset.code));
  bindSearch();
}

function holdAdvice(s, a) {
  const h = holds[s.code];
  if (!h || !h.cost || !h.lots) return "";
  const c = s.last.close, L = s.levels, pct = (c / h.cost - 1) * 100;
  const tips = [];
  if (a?.holder) tips.push(esc(a.holder));
  if (c <= L.stop) tips.push(`收盤 ${px(c)} 已在停損價 ${px(L.stop)} 以下，依紀律應出場或至少減碼。`);
  else if (pct <= -10) tips.push(`帳面虧損 ${fmt(-pct, 1)}%，留意停損價 ${px(L.stop)}，跌破就不要再凹。`);
  if (c >= L.target1) tips.push(`已到第一停利 ${px(L.target1)}，可先賣一部分入袋，剩下的用 ${px(L.trail)} 移動停利。`);
  else if (pct >= 15) tips.push(`帳面獲利 ${fmt(pct, 1)}%，可把停利拉到 ${px(L.trail)}，跌破就先獲利了結。`);
  return tips.length ? `<div class="warn" style="background:var(--brand-soft);color:var(--ink)"><b>針對你的持股：</b>${tips.join(" ")}</div>` : "";
}

function renderDetail(s) {
  cur = s;
  const a = advOf(s.code), k = kindOf(s), L = s.levels, I = s.ind, F = s.fund;
  $("#title").textContent = `${s.name} ${s.code}`;
  $("#back").hidden = false;
  $("#sub").innerHTML = `<span class="num ${cls(s.last.chg)}" style="font-size:1.05rem;font-weight:700">${px(s.last.close)} ${sgn(s.last.chg, s.last.close < 100 ? 2 : 1)}（${sgn(s.last.pct)}%）</span> · ${md(s.last.date)} 收盤 · ${s.industry ? esc(s.industry) : ""}`;
  const h = holds[s.code] || {};

  const verdict = a ? `
    <div class="card pad verdict v-${k}">
      <h2>Claude 的判斷 <small>${md(ADV.dataDate || ADV.date)} 收盤後${stale() ? "・待更新" : ""}</small></h2>
      <p class="act ${k === "buy" ? "up" : k === "sell" ? "down" : ""}">${esc(a.action)}${a.confidence ? `<span class="note" style="font-weight:400;margin-left:8px">把握度：${esc(a.confidence)}</span>` : ""}</p>
      <p>${esc(a.summary)}</p>
      ${a.detail ? `<p class="note" style="font-size:.88rem;color:var(--ink)">${esc(a.detail)}</p>` : ""}
      <dl class="plan">
        ${a.buy ? `<dt>何時買</dt><dd>${esc(a.buy)}</dd>` : ""}
        ${a.sell ? `<dt>何時賣</dt><dd>${esc(a.sell)}</dd>` : ""}
        ${a.stop ? `<dt>停損</dt><dd>${esc(a.stop)}</dd>` : ""}
        ${a.invalidate ? `<dt>看法改變</dt><dd>${esc(a.invalidate)}</dd>` : ""}
      </dl>
      ${holdAdvice(s, a)}
    </div>` : s.live ? liveVerdict(s, k) : `<div class="card pad verdict v-${k}"><h2>Claude 的判斷</h2><p class="note">這檔還沒有判斷，下次收盤後更新時會補上。以下為程式依指標的評分。</p>${holdAdvice(s, null)}</div>`;

  const warns = s.warnings?.length ? `<div class="card pad"><h2>⚠️ 注意</h2>${s.warnings.map(w => `<div class="warn">${esc(w)}</div>`).join("")}</div>` : "";

  const holdCard = `
    <div class="card pad">
      <h2>我的持股 <small>只存在這支手機</small></h2>
      <div class="hold">
        <label>買進成本（元／股）<input id="hcost" type="number" inputmode="decimal" step="0.01" value="${h.cost ?? ""}" placeholder="例如 ${px(s.last.close)}"></label>
        <label>張數<input id="hlots" type="number" inputmode="decimal" step="0.001" value="${h.lots ?? ""}" placeholder="例如 1"></label>
        <button id="hsave">儲存</button>${h.lots ? `<button class="ghost" id="hdel">清除</button>` : ""}
      </div>
      <div class="pl" id="hpl">${h.cost && h.lots ? (() => { const pl = (s.last.close - h.cost) * h.lots * 1000; return `市值 ${fmt(Math.round(s.last.close * h.lots * 1000), 0)} 元，損益 <b class="num ${cls(pl)}">${sgn(Math.round(pl), 0)} 元（${sgn((s.last.close / h.cost - 1) * 100)}%）</b>，未計手續費與交易稅`; })() : `<span class="note">輸入成本與張數，會依停損、停利價提醒你該怎麼處理這筆持股。零股請填小數，例如 0.1 張＝100 股。</span>`}</div>
    </div>`;

  const chart = `
    <div class="card pad">
      <h2>走勢圖 <small>日K・已還原權息</small></h2>
      <div class="seg">${[60, 90, 130].map(n => `<button data-r="${n}" class="${range === n ? "on" : ""}">${n === 60 ? "3 個月" : n === 90 ? "4 個月" : "6 個月"}</button>`).join("")}</div>
      <div id="chart"></div>
      <div class="legend"><span><i style="background:#e0a100"></i>5日線</span><span><i style="background:#3b82f6"></i>月線</span><span><i style="background:#a855f7"></i>季線</span><span><i style="background:var(--up);height:1px;border-top:1px dashed var(--up)"></i>停利</span><span><i style="background:var(--down);height:1px"></i>停損</span><span><i style="background:var(--brand-soft);height:8px"></i>買進區間</span></div>
    </div>`;

  const lv = `
    <div class="card pad">
      <h2>參考價位 <small>程式依均線與波動度計算（波段）</small></h2>
      <div class="kv">
        <div><span>買進區間</span><b class="num">${px(L.buyLo)} – ${px(L.buyHi)}</b></div>
        <div><span>停損</span><b class="num down">${px(L.stop)}</b></div>
        <div><span>第一停利</span><b class="num up">${px(L.target1)}</b></div>
        <div><span>第二停利</span><b class="num up">${px(L.target2)}</b></div>
        <div><span>移動停利</span><b class="num">${px(L.trail)}</b></div>
        <div><span>建議</span><b style="font-size:.85rem">${esc(L.plan)}</b></div>
      </div>
      <p class="note" style="margin:8px 0 0">停損：收盤跌破就出場。移動停利：持股獲利後，收盤跌破此價先出場保住獲利。</p>
    </div>`;

  const score = `
    <div class="card pad">
      <h2>程式評分 <b class="num ${cls(s.score)}">${sgn(s.score, 0)}</b><span class="badge ${KIND[SIGNAL_KIND[s.signal]]}">${esc(s.signal)}</span><small>範圍約 −12 ～ +12</small></h2>
      <ul class="reasons">${s.reasons.map(r => `<li><span class="p num ${cls(r.pts)}">${r.pts ? sgn(r.pts, 0) : "·"}</span><span>${esc(r.text)}</span></li>`).join("")}</ul>
    </div>`;

  const tech = `
    <div class="card pad">
      <h2>技術指標</h2>
      <div class="kv">
        <div><span>5 日線</span><b class="num">${px(I.ma5)}</b></div>
        <div><span>月線 MA20</span><b class="num">${px(I.ma20)}</b></div>
        <div><span>季線 MA60</span><b class="num">${px(I.ma60)}</b></div>
        <div><span>半年線 MA120</span><b class="num">${px(I.ma120)}</b></div>
        <div><span>KD</span><b class="num">${fmt(I.k, 0)} / ${fmt(I.d, 0)}</b></div>
        <div><span>RSI(14)</span><b class="num">${fmt(I.rsi, 0)}</b></div>
        <div><span>MACD 柱</span><b class="num ${cls(I.osc)}">${sgn(I.osc, 2)}</b></div>
        <div><span>布林通道</span><b class="num">${px(I.bbLo)} – ${px(I.bbUp)}</b></div>
        <div><span>量比（對 20 日均量）</span><b class="num">${fmt(I.volRatio, 1)} 倍</b></div>
        <div><span>20 日均量</span><b class="num">${fmt(I.avgLots20, 0)} 張</b></div>
        <div><span>日均振幅 ATR</span><b class="num">${px(I.atr)}（${fmt(I.atrPct, 1)}%）</b></div>
        <div><span>一年高／低</span><b class="num">${px(I.hi250)} / ${px(I.lo250)}</b></div>
        <div><span>距一年高點</span><b class="num ${cls(I.fromHi250)}">${sgn(I.fromHi250, 1)}%</b></div>
        <div><span>近 5 日漲跌</span><b class="num ${cls(I.ret5)}">${sgn(I.ret5, 1)}%</b></div>
        <div><span>近 20 日漲跌</span><b class="num ${cls(I.ret20)}">${sgn(I.ret20, 1)}%</b></div>
        <div><span>近 60 日漲跌</span><b class="num ${cls(I.ret60)}">${sgn(I.ret60, 1)}%</b></div>
      </div>
    </div>`;

  const inst = s.inst.series.slice(-10).reverse();
  const instNote = s.inst.noData ? `<p class="note">法人資料暫時沒有。</p>` : s.live ? `<p class="note" style="margin:0">近 5 個交易日合計；每日明細要加入觀察清單後才有。</p>` : "";
  const instCard = `
    <div class="card pad">
      <h2>三大法人 <small>單位：張</small></h2>
      ${s.inst.noData ? "" : `<div class="kv" style="margin-bottom:10px">
        <div><span>外資 近 5 日</span><b class="num ${cls(s.inst.f5)}">${lots(s.inst.f5)}</b></div>
        <div><span>投信 近 5 日</span><b class="num ${cls(s.inst.t5)}">${lots(s.inst.t5)}</b></div>
        <div><span>自營商 近 5 日</span><b class="num ${cls(s.inst.d5)}">${lots(s.inst.d5)}</b></div>
      </div>`}
      ${instNote}${inst.length ? `<div class="tbl"><table class="inst num"><tr><th>日期</th><th>外資</th><th>投信</th><th>自營商</th><th>合計</th></tr>
      ${inst.map(r => `<tr><td>${md(r[0])}</td>${r.slice(1).map(x => `<td class="${cls(x)}">${Math.round(x / 1000).toLocaleString("zh-TW")}</td>`).join("")}</tr>`).join("")}</table></div>` : ""}
    </div>`;

  const fund = fundCard(F);

  const tail = s.live ? requestCard({ code: s.code, name: s.name }, true)
    : `<p class="note" style="text-align:center;margin:.5rem 0 1rem">不想再追蹤這檔？<a href="${issueUrl("移除", s)}" target="_blank" rel="noopener">申請從觀察清單移除</a></p>`;
  $("#main").innerHTML = verdict + warns + chart + lv + holdCard + score + tech + instCard + fund + tail;
  drawChart();
  document.querySelectorAll(".seg button").forEach(b => b.onclick = () => { range = +b.dataset.r; document.querySelectorAll(".seg button").forEach(x => x.classList.toggle("on", x === b)); drawChart(); });
  $("#hsave").onclick = () => {
    const cost = parseFloat($("#hcost").value), l = parseFloat($("#hlots").value);
    if (!(cost > 0) || !(l > 0)) return toast("請輸入成本與張數");
    holds[s.code] = { cost, lots: l }; store("st_hold", holds); toast("已儲存"); renderDetail(s);
  };
  const del = $("#hdel");
  if (del) del.onclick = () => { delete holds[s.code]; store("st_hold", holds); toast("已清除"); renderDetail(s); };
}

function drawChart() {
  const s = cur, n = Math.min(range, s.bars.length);
  const bars = s.bars.slice(-n), off = s.bars.length - n;
  const ma = k => s.ma[k].slice(-n);
  const box = $("#chart").clientWidth || 340;
  const W = 720, k = W / box;                       // SVG 單位／螢幕像素
  // 標籤跟著字體放大，但設上限，避免小螢幕上把圖擠扁
  const fsz = Math.min(parseFloat(getComputedStyle(document.documentElement).fontSize), 18) * 0.72 * k;
  const padL = 6, padR = Math.round(fsz * 4.4), top = Math.round(fsz * 0.8);
  const ph = Math.round(Math.max(box * 0.62, 190) * k), vh = Math.round(Math.max(box * 0.16, 48) * k);
  const vTop = top + ph + Math.round(fsz * 2), H = vTop + vh + Math.round(fsz * 1.4);
  const L = s.levels;
  let hi = Math.max(...bars.map(b => b[2])), lo = Math.min(...bars.map(b => b[3]));
  for (const v of [L.stop, L.target1]) if (v) { hi = Math.max(hi, v); lo = Math.min(lo, v); }
  const pr = (hi - lo) * 0.04; hi += pr; lo -= pr;
  const y = p => top + (hi - p) / (hi - lo) * ph;
  const cw = (W - padL - padR) / n, x = i => padL + cw * (i + 0.5);
  const vmax = Math.max(...bars.map(b => b[5])) || 1;
  const css = getComputedStyle(document.documentElement);
  const UP = css.getPropertyValue("--up").trim(), DN = css.getPropertyValue("--down").trim(), LINE = css.getPropertyValue("--line").trim(), SOFT = css.getPropertyValue("--brand-soft").trim();
  let g = "";
  // 買進區間
  if (L.buyLo && L.buyHi) g += `<rect x="${padL}" width="${W - padL - padR}" y="${y(Math.min(hi, L.buyHi))}" height="${Math.max(1, y(Math.max(lo, L.buyLo)) - y(Math.min(hi, L.buyHi)))}" fill="${SOFT}" opacity=".9"/>`;
  // 格線
  // 格線數依空間決定；跟停損、停利標籤太近的價格標籤不畫
  const marks = [L.stop, L.target1].filter(v => v && v >= lo && v <= hi).map(y);
  const ng = Math.max(2, Math.min(4, Math.floor(ph / (fsz * 2.6))));
  for (let i = 0; i <= ng; i++) {
    const p = lo + (hi - lo) * i / ng, yy = y(p);
    g += `<line x1="${padL}" x2="${W - padR}" y1="${yy}" y2="${yy}" stroke="${LINE}" stroke-width=".6"/>`;
    if (yy > fsz * 0.6 && yy < top + ph && !marks.some(m => Math.abs(m - yy) < fsz * 1.15)) g += `<text x="${W - padR + 4}" y="${yy + fsz * 0.35}">${px(+p.toPrecision(4))}</text>`;
  }
  // K 棒
  bars.forEach((b, i) => {
    const [, o, h, l, c, v] = b, col = c > o ? UP : c < o ? DN : css.getPropertyValue("--flat").trim();
    const bw = Math.max(1, cw * 0.62);
    g += `<line x1="${x(i)}" x2="${x(i)}" y1="${y(h)}" y2="${y(l)}" stroke="${col}" stroke-width="1"/>`;
    g += `<rect x="${x(i) - bw / 2}" y="${y(Math.max(o, c))}" width="${bw}" height="${Math.max(1, Math.abs(y(o) - y(c)))}" fill="${c >= o ? (c === o ? col : "none") : col}" stroke="${col}" stroke-width="1"/>`;
    const prev = i ? bars[i - 1][4] : (off ? s.bars[off - 1][4] : o);
    g += `<rect x="${x(i) - bw / 2}" y="${vTop + vh - v / vmax * vh}" width="${bw}" height="${v / vmax * vh}" fill="${c >= prev ? UP : DN}" opacity=".55"/>`;
  });
  // 均線
  const line = (arr, col) => { let d = ""; arr.forEach((v, i) => { if (v != null) d += (d ? "L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1); }); return `<path d="${d}" fill="none" stroke="${col}" stroke-width="1.4"/>`; };
  g += line(ma("5"), "#e0a100") + line(ma("20"), "#3b82f6") + line(ma("60"), "#a855f7");
  // 停損、停利
  const hl = (v, col, t, dash, dy = 0) => v && v >= lo && v <= hi ? `<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" stroke="${col}" stroke-width="1.2" ${dash ? 'stroke-dasharray="5 4"' : ""}/><text x="${W - padR + 4}" y="${y(v) + fsz * 0.35 + dy}" style="fill:${col};font-weight:700">${t}</text>` : "";
  g += hl(L.stop, DN, "損 " + px(L.stop)) + hl(L.target1, UP, "利 " + px(L.target1), 1, L.stop && Math.abs(y(L.stop) - y(L.target1)) < fsz * 1.15 ? -fsz * 1.15 : 0);
  // 日期
  [0, Math.floor(n / 2), n - 1].forEach((i, j) => g += `<text x="${x(i)}" y="${H - fsz * 0.25}" text-anchor="${["start", "middle", "end"][j]}">${md(bars[i][0])}</text>`);
  g += `<text x="${padL}" y="${vTop - fsz * 0.3}">成交量</text>`;
  $("#chart").innerHTML = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(s.name)} 日K線圖" style="font-size:${fsz.toFixed(1)}px">${g}</svg>`;
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
init();

function fundCard(F) {
  return `
    <div class="card pad">
      <h2>基本面</h2>
      <div class="kv">
        <div><span>本益比</span><b class="num">${F.pe ? fmt(F.pe, 1) : "虧損／無"}</b></div>
        <div><span>股價淨值比</span><b class="num">${fmt(F.pb, 2)}</b></div>
        <div><span>殖利率</span><b class="num">${F.yield != null ? fmt(F.yield, 2) + "%" : "—"}</b></div>
        <div><span>${F.revMonth ? esc(F.revMonth) + " 營收年增" : "月營收年增"}</span><b class="num ${cls(F.revYoy)}">${sgn(F.revYoy, 1)}%</b></div>
        <div><span>營收月增</span><b class="num ${cls(F.revMom)}">${sgn(F.revMom, 1)}%</b></div>
        <div><span>今年累計年增</span><b class="num ${cls(F.revCumYoy)}">${sgn(F.revCumYoy, 1)}%</b></div>
      </div>
      ${F.revNote ? `<p class="note" style="margin:8px 0 0">公司說明：${esc(F.revNote)}</p>` : ""}
    </div>`;
}

// 觀察清單以外的股票：程式依指標給的建議（不是 Claude 的判斷）
function liveVerdict(s, k) {
  const L = s.levels, sig = s.signal;
  const act = { "偏多": "可分批買進", "中性偏多": "可小量分批", "中性": "觀望", "中性偏空": "觀望，不追", "偏空": "避開／減碼" }[sig];
  const kind = SIGNAL_KIND[sig];
  const why = s.reasons.filter(r => r.pts).sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts)).slice(0, 3).map(r => r.text).join("；");
  return `<div class="card pad verdict v-${kind}">
    <h2>程式即時分析 <small>${md(s.last.date)} 收盤・不是 Claude 的判斷</small></h2>
    <p class="act ${kind === "buy" ? "up" : kind === "sell" ? "down" : ""}">${act}<span class="badge ${KIND[kind]}" style="margin-left:.5rem;vertical-align:middle">${esc(sig)} ${sgn(s.score, 0)}</span></p>
    <p>${esc(L.plan)}。主要依據：${esc(why || "訊號不明確")}。</p>
    <dl class="plan">
      <dt>參考買點</dt><dd>${px(L.buyLo)} – ${px(L.buyHi)}</dd>
      <dt>停損</dt><dd>收盤跌破 ${px(L.stop)}</dd>
      <dt>停利</dt><dd>${px(L.target1)} 先賣一部分，再用 ${px(L.trail)} 移動停利</dd>
    </dl>
    <p class="note" style="margin:.4rem 0 0">這是公式算出來的，沒有考慮新聞、產業前景與公司狀況。要 Claude 綜合判斷，請按頁面最下面的「請 Claude 分析」。</p>
    ${holdAdvice(s, null)}
  </div>`;
}
