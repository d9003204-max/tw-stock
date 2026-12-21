// 股票分析 PWA
const VERSION = "1.1.0";
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const KIND = { buy: "b-buy", hold: "b-hold", wait: "b-wait", sell: "b-sell" };
const ACTION_KIND = { "買進": "buy", "分批買進": "buy", "加碼": "buy", "續抱": "hold", "持有": "hold", "觀望": "wait", "等待": "wait", "減碼": "sell", "賣出": "sell", "停損": "sell" };
const SIGNAL_KIND = { "偏多": "buy", "中性偏多": "hold", "中性": "wait", "中性偏空": "wait", "偏空": "sell" };

let DATA = null, ADV = null, cur = null, range = 90;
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
    [DATA, ADV] = await Promise.all([getJSON("data/stocks.json"), getJSON("data/advice.json").catch(() => null)]);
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
  if (s) renderDetail(s); else renderList();
  scrollTo(0, 0);
}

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
  $("#main").innerHTML = ov + list.map(s => {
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
    </div>` : `<div class="card pad verdict v-${k}"><h2>Claude 的判斷</h2><p class="note">這檔還沒有判斷，下次收盤後更新時會補上。以下為程式依指標的評分。</p>${holdAdvice(s, null)}</div>`;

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
  const instCard = `
    <div class="card pad">
      <h2>三大法人 <small>單位：張</small></h2>
      <div class="kv" style="margin-bottom:10px">
        <div><span>外資 近 5 日</span><b class="num ${cls(s.inst.f5)}">${lots(s.inst.f5)}</b></div>
        <div><span>投信 近 5 日</span><b class="num ${cls(s.inst.t5)}">${lots(s.inst.t5)}</b></div>
        <div><span>自營商 近 5 日</span><b class="num ${cls(s.inst.d5)}">${lots(s.inst.d5)}</b></div>
      </div>
      <div class="tbl"><table class="inst num"><tr><th>日期</th><th>外資</th><th>投信</th><th>自營商</th><th>合計</th></tr>
      ${inst.map(r => `<tr><td>${md(r[0])}</td>${r.slice(1).map(x => `<td class="${cls(x)}">${Math.round(x / 1000).toLocaleString("zh-TW")}</td>`).join("")}</tr>`).join("")}</table></div>
    </div>`;

  const fund = `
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

  $("#main").innerHTML = verdict + warns + chart + lv + holdCard + score + tech + instCard + fund;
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
