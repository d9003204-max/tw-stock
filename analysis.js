// 即時分析：與 data/build.py 的 analyze() 相同的指標、評分與參考價位（JavaScript 版）
// 供 App 查詢觀察清單以外的股票使用。修改評分規則時，兩邊要一起改。
(function (root) {
  const sma = (a, n) => { const out = []; let s = 0; a.forEach((x, i) => { s += x; if (i >= n) s -= a[i - n]; out.push(i >= n - 1 ? s / n : null); }); return out; };
  const ema = (a, n) => { const out = [], k = 2 / (n + 1); let e = null; for (const x of a) { e = e === null ? x : e + k * (x - e); out.push(e); } return out; };
  function kd(h, l, c, n = 9) {
    const K = [], D = []; let k = 50, d = 50;
    for (let i = 0; i < c.length; i++) {
      const s = Math.max(0, i - n + 1), lo = Math.min(...l.slice(s, i + 1)), hi = Math.max(...h.slice(s, i + 1));
      const rsv = hi === lo ? 50 : (c[i] - lo) / (hi - lo) * 100;
      k = k * 2 / 3 + rsv / 3; d = d * 2 / 3 + k / 3; K.push(k); D.push(d);
    }
    return [K, D];
  }
  function rsi(c, n = 14) {
    const out = [null]; let ag = 0, al = 0;
    for (let i = 1; i < c.length; i++) {
      const ch = c[i] - c[i - 1], g = Math.max(ch, 0), lo = Math.max(-ch, 0);
      if (i <= n) { ag += g / n; al += lo / n; } else { ag = (ag * (n - 1) + g) / n; al = (al * (n - 1) + lo) / n; }
      out.push(i < n ? null : (al === 0 ? 100 : 100 - 100 / (1 + ag / al)));
    }
    return out;
  }
  function atr(h, l, c, n = 14) {
    const out = []; let a = null;
    for (let i = 0; i < c.length; i++) {
      const tr = i === 0 ? h[i] - l[i] : Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
      a = a === null ? tr : (a * (n - 1) + tr) / n; out.push(a);
    }
    return out;
  }
  function std(a, n) {
    return a.map((_, i) => { if (i < n - 1) return null; const w = a.slice(i - n + 1, i + 1), m = w.reduce((x, y) => x + y, 0) / n; return Math.sqrt(w.reduce((s, x) => s + (x - m) ** 2, 0) / n); });
  }
  const tick = p => p < 10 ? 0.01 : p < 50 ? 0.05 : p < 100 ? 0.1 : p < 500 ? 0.5 : p < 1000 ? 1 : 5;
  function rp(p, mode = "near") {
    if (p == null) return null;
    const t = tick(p), q = p / t;
    const r = mode === "near" ? Math.round(q) : mode === "down" ? Math.trunc(q) : -Math.trunc(-q);
    return Math.round(r * t * 100) / 100;
  }
  const r2 = (x, n = 2) => x == null || isNaN(x) ? null : Math.round(x * 10 ** n) / 10 ** n;
  const f0 = x => Math.round(x).toLocaleString("en-US");

  // 還原權值：用官方漲跌價差推回參考價（同 build.py adjust）
  function adjust(raw) {
    const bars = raw.map(b => b.slice(0, 6)), events = [];
    let pf = 1, vf = 1;
    for (let i = raw.length - 1; i > 0; i--) {
      const c = raw[i][4], prev = raw[i - 1][4], chg = raw[i].length > 6 ? raw[i][6] : null;
      let f = 1;
      if (chg != null) f = prev ? (c - chg) / prev : 1;
      else if (prev && Math.abs(c / prev - 1) > 0.105) f = raw[i][1] / prev;
      if (f <= 0 || Math.abs(f - 1) < 0.002) f = 1;
      if (f !== 1) { events.push([raw[i][0], Math.round(f * 1e4) / 1e4]); pf *= f; if (f < 0.8 || f > 1.25) vf *= f; }
      if (pf !== 1) { const b = bars[i - 1]; bars[i - 1] = [b[0], b[1] * pf, b[2] * pf, b[3] * pf, b[4] * pf, Math.round(b[5] / vf)]; }
    }
    return [bars, events];
  }

  function trendOf(bars) {
    if (bars.length < 60) return null;
    const c = bars.map(b => b[4]), m20 = sma(c, 20).at(-1), m60 = sma(c, 60).at(-1), x = c.at(-1);
    return { close: x, state: x > m20 && x > m60 ? "多頭" : x < m20 && x < m60 ? "空頭" : "盤整" };
  }

  // s: {code, name, market}；raw: [[日期, 開, 高, 低, 收, 股數, 漲跌價差]]；inst: {f5, t5, d5}；fund: {pe, pb, yield, revMonth, revYoy, ...}
  function analyze(s, raw, inst, fund, marketTrend) {
    const [bars, adjEvents] = adjust(raw);
    const c = bars.map(b => b[4]), h = bars.map(b => b[2]), l = bars.map(b => b[3]), v = bars.map(b => b[5]), n = c.length;
    if (n < 30) return null;
    const ma = {}; for (const k of [5, 10, 20, 60, 120]) ma[k] = sma(c, k);
    const [K, D] = kd(h, l, c), e12 = ema(c, 12), e26 = ema(c, 26), dif = e12.map((x, i) => x - e26[i]), dea = ema(dif, 9), osc = dif.map((x, i) => x - dea[i]);
    const R = rsi(c), A = atr(h, l, c), sd = std(c, 20), vma20 = sma(v, 20);
    const last = c[n - 1], prev = c[n - 2], a = A[n - 1];
    const m20 = ma[20][n - 1], m60 = ma[60][n - 1], m120 = ma[120][n - 1];
    const i5 = Math.max(0, n - 6), m20Up = m20 != null && ma[20][i5] != null && m20 > ma[20][i5];
    const tail = (arr, k) => arr.slice(Math.max(0, arr.length - k));
    const hi250 = Math.max(...tail(h, 250)), lo250 = Math.min(...tail(l, 250)), hi20 = Math.max(...tail(h, 20)), lo10 = Math.min(...tail(l, 10)), lo20 = Math.min(...tail(l, 20));
    const volRatio = vma20[n - 1] ? v[n - 1] / vma20[n - 1] : null, avgLots = (vma20[n - 1] || 0) / 1000;
    let score = 0; const reasons = [];
    const add = (pts, text) => { score += pts; reasons.push({ pts, text }); };
    const note = text => reasons.push({ pts: 0, text });

    if (m20 != null) {
      add(last > m20 ? 1 : -1, `收盤${last > m20 ? "站上" : "跌破"}月線（MA20 ${m20.toFixed(2)}）`);
      add(m20Up ? 1 : -1, `月線${m20Up ? "上彎" : "下彎"}`);
    }
    if (m60 != null) add(last > m60 ? 1 : -1, `收盤在季線（MA60 ${m60.toFixed(2)}）${last > m60 ? "之上" : "之下"}`);
    if (m120 != null && m60 != null && m20 != null) {
      if (last > m20 && m20 > m60 && m60 > m120) add(1, "均線多頭排列（月>季>半年）");
      else if (last < m20 && m20 < m60 && m60 < m120) add(-1, "均線空頭排列（月<季<半年）");
    }
    const o = osc[n - 1], o1 = osc[n - 2];
    if (o > 0 && o > o1) add(1, "MACD 柱狀體翻紅且擴大");
    else if (o < 0 && o < o1) add(-1, "MACD 柱狀體翻綠且擴大");
    else if (o > 0) note("MACD 紅柱縮短，上漲動能減弱");
    else note("MACD 綠柱縮短，下跌動能減弱");
    let crossUp = false, crossDn = false;
    for (let i = n - 3; i < n; i++) { if (K[i] > D[i] && K[i - 1] <= D[i - 1]) crossUp = true; if (K[i] < D[i] && K[i - 1] >= D[i - 1]) crossDn = true; }
    const k = K[n - 1];
    if (crossUp && k < 50) add(1, `KD 低檔黃金交叉（K ${k.toFixed(0)}）`);
    else if (crossDn && k > 50) add(-1, `KD 高檔死亡交叉（K ${k.toFixed(0)}）`);
    if (k > 85) note(`KD 過熱（K ${k.toFixed(0)}），追高風險大`); else if (k < 15) note(`KD 超賣（K ${k.toFixed(0)}），留意止跌訊號`);
    const r = R[n - 1];
    if (r != null) { if (r > 78) add(-1, `RSI ${r.toFixed(0)} 過熱`); else if (r < 25) add(1, `RSI ${r.toFixed(0)} 超賣，易有反彈`); }
    if (volRatio && volRatio > 1.8) {
      if (last > prev) add(1, `帶量上漲（成交量為 20 日均量 ${volRatio.toFixed(1)} 倍）`);
      else if (last < prev) add(-1, `帶量下跌（成交量為 20 日均量 ${volRatio.toFixed(1)} 倍）`);
    }
    const h60 = h.slice(Math.max(0, n - 61), n - 1), l60 = l.slice(Math.max(0, n - 61), n - 1);
    if (last >= Math.max(...h60)) add(1, "收盤創近 3 個月新高"); else if (last <= Math.min(...l60)) add(-1, "收盤創近 3 個月新低");
    const f5 = inst?.f5 || 0, t5 = inst?.t5 || 0, d5 = inst?.d5 || 0, ft5 = f5 + t5, ratio = ft5 / ((vma20[n - 1] || 1) * 5);
    if (inst) {
      if (ratio > 0.12) add(2, `外資＋投信近 5 日大買 ${f0(ft5 / 1000)} 張（占成交量 ${(ratio * 100).toFixed(0)}%）`);
      else if (ratio > 0.04) add(1, `外資＋投信近 5 日買超 ${f0(ft5 / 1000)} 張`);
      else if (ratio < -0.12) add(-2, `外資＋投信近 5 日大賣 ${f0(-ft5 / 1000)} 張（占成交量 ${(-ratio * 100).toFixed(0)}%）`);
      else if (ratio < -0.04) add(-1, `外資＋投信近 5 日賣超 ${f0(-ft5 / 1000)} 張`);
    }
    const F = fund || {};
    if (F.revYoy != null) { if (F.revYoy > 20) add(1, `${F.revMonth} 營收年增 ${F.revYoy.toFixed(0)}%`); else if (F.revYoy < -20) add(-1, `${F.revMonth} 營收年減 ${(-F.revYoy).toFixed(0)}%`); }
    const pe = F.pe, isEtf = /^00/.test(s.code);
    if (!isEtf) {
      if (!pe) add(-1, "近四季未獲利（無本益比）"); else if (pe < 12) add(1, `本益比 ${pe.toFixed(1)} 偏低`); else if (pe > 45) add(-1, `本益比 ${pe.toFixed(1)} 偏高`);
    }
    const mt = marketTrend?.[s.market === "tpex" ? "otc" : "taiex"];
    if (mt) { const nm = s.market === "tpex" ? "櫃買指數" : "加權指數"; if (mt.state === "多頭") add(1, `${nm}在月線、季線之上`); else if (mt.state === "空頭") add(-1, `${nm}跌破月線、季線`); }
    const signal = score >= 5 ? "偏多" : score >= 2 ? "中性偏多" : score >= -1 ? "中性" : score >= -4 ? "中性偏空" : "偏空";

    const extended = m20 != null && last - m20 > 2 * a;
    let buyLo, buyHi, plan;
    if (m20 != null && last > m20) { buyLo = Math.max(m20, last - 2 * a); buyHi = extended ? m20 + a : last; plan = extended ? "等回檔到月線附近再分批買" : "現價到月線之間可分批買"; }
    else { const trig = m20 != null ? m20 : last + a; buyLo = trig; buyHi = trig + a; plan = `先觀望，收盤站回月線 ${rp(trig)} 再考慮進場`; }
    let stop = Math.min(lo10, buyLo) - 0.5 * a; stop = Math.max(stop, buyLo - 3 * a);
    const t1 = hi20 > last + a ? hi20 : last + 3 * a, t2 = hi250 > t1 + a ? hi250 : t1 + 2 * a, trail = Math.max(ma[10][n - 1] || 0, last - 2.5 * a);

    const warn = [];
    if (avgLots < 300) warn.push(`成交量很小（20 日均量約 ${f0(avgLots)} 張），掛單買賣可能不易成交，價格也容易被少數單子拉動`);
    if (F.yield && F.yield > 15) warn.push(`官方資料殖利率 ${F.yield.toFixed(1)}% 異常高，多半是減資退還股款或一次性配發，不代表每年都有`);
    if (a / last > 0.05) warn.push(`波動很大（每日平均振幅約 ${(a / last * 100).toFixed(1)}%），部位要比平常小`);
    const big = adjEvents.filter(e => e[1] < 0.8 || e[1] > 1.25);
    if (big.length) warn.push(`${big[0][0]} 有減資、面額變更或分割（價格換算比例 ${big[0][1]}），之前的股價已換算成現在的基準，請勿與舊報價直接比較`);
    if (n < 120) warn.push(`可用的歷史資料只有 ${n} 個交易日（新上市或資料不足），半年線等長期指標可能不準`);

    const lb = bars[n - 1], at = (arr, i) => arr[i] ?? null;
    return {
      code: s.code, name: s.name, market: s.market, industry: F.industry || null, live: true,
      last: { date: lb[0], close: last, chg: r2(last - prev), pct: r2((last / prev - 1) * 100), open: lb[1], high: lb[2], low: lb[3], vol: v[n - 1] },
      ind: {
        ma5: r2(ma[5][n - 1]), ma10: r2(ma[10][n - 1]), ma20: r2(m20), ma60: r2(m60), ma120: r2(m120),
        k: r2(k, 1), d: r2(D[n - 1], 1), dif: r2(dif[n - 1], 3), dea: r2(dea[n - 1], 3), osc: r2(o, 3), rsi: r2(r, 1),
        atr: r2(a), atrPct: r2(a / last * 100), bbUp: m20 != null ? r2(m20 + 2 * sd[n - 1]) : null, bbLo: m20 != null ? r2(m20 - 2 * sd[n - 1]) : null,
        volRatio: r2(volRatio), avgLots20: Math.round(avgLots), hi250: r2(hi250), lo250: r2(lo250), hi20: r2(hi20), lo20: r2(lo20),
        ret5: n > 6 ? r2((last / c[n - 6] - 1) * 100) : null, ret20: n > 21 ? r2((last / c[n - 21] - 1) * 100) : null,
        ret60: n > 61 ? r2((last / c[n - 61] - 1) * 100) : null, fromHi250: r2((last / hi250 - 1) * 100),
      },
      inst: { f5, t5, d5, trustStreak: 0, series: [], noData: !inst },
      fund: { pe: pe ?? null, pb: F.pb ?? null, yield: F.yield ?? null, revMonth: F.revMonth ?? null, revYoy: F.revYoy ?? null, revMom: F.revMom ?? null, revCumYoy: F.revCumYoy ?? null, revNote: null },
      score, signal, reasons, warnings: warn,
      levels: { plan, buyLo: rp(buyLo, "down"), buyHi: rp(buyHi, "up"), stop: rp(stop, "down"), target1: rp(t1), target2: rp(t2), trail: rp(trail, "down") },
      bars: bars.slice(-130).map(b => [b[0], r2(b[1]), r2(b[2]), r2(b[3]), r2(b[4]), b[5]]),
      ma: Object.fromEntries([5, 20, 60].map(k => [String(k), ma[k].slice(-130).map(x => r2(x))])),
    };
  }

  root.StockAnalysis = { analyze, adjust, trendOf, rp };
  if (typeof module !== "undefined") module.exports = root.StockAnalysis;
})(typeof window !== "undefined" ? window : globalThis);
