#!/usr/bin/env python3
"""股票分析資料整理（只用 Python 標準函式庫）

從證交所（TWSE）、櫃買中心（TPEx）公開資料抓取觀察清單內每檔股票的：
  - 日線（開高低收量，約 13 個月）→ 均線、KD、MACD、RSI、布林、ATR
  - 三大法人買賣超（最近 30 個交易日）
  - 本益比、股價淨值比、殖利率；最新月營收
  - 加權指數、櫃買指數（大盤趨勢）
依規則打分數並算出參考價位，輸出 data/stocks.json。
Claude 的判斷另外寫在 data/advice.json（不由這支程式產生）。

歷史資料快取在 data/history/，每天只補抓最新的月份與日期。
用法：python3 data/build.py
"""
import json
import os
import re
import sys
import time
import urllib.request
import urllib.error
from datetime import date, datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
HIST = os.path.join(HERE, "history")
TW = timezone(timedelta(hours=8))
UA = "Mozilla/5.0 (weekend-tw stock analysis; +https://github.com)"
MONTHS_BACK = 13
INST_DAYS = 30
GAP = {"www.twse.com.tw": 3.0}  # 證交所對頻繁查詢會暫時封鎖，也會偶發 307，每次查詢間隔一下
GAP_DEFAULT = 1.5

_last = {}


class Blocked(Exception):
    pass


def get_json(url, tries=6, required=True):
    """抓 JSON；required=False 時失敗回傳 None，不中斷整個更新"""
    host = url.split("/")[2]
    for i in range(tries):
        wait = GAP.get(host, GAP_DEFAULT) - (time.time() - _last.get(host, 0))
        if wait > 0:
            time.sleep(wait)
        _last[host] = time.time()
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=40) as r:
                if r.geturl() != url and "response=json" not in r.geturl():
                    raise Blocked(r.geturl())
                raw = r.read().decode("utf-8-sig")
            return json.loads(raw)
        except urllib.error.HTTPError as e:
            pause = (6 * (i + 1)) if e.code in (307, 302) else 60 if e.code in (403, 429) else 5 * (i + 1)
            print(f"  重試 {i + 1}/{tries}（HTTP {e.code}，等 {pause} 秒）: {url}", file=sys.stderr)
            time.sleep(pause)
        except Blocked:
            print(f"  被轉址，稍後重試: {url}", file=sys.stderr)
            time.sleep(6 * (i + 1))
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, ConnectionError, OSError) as e:
            print(f"  重試 {i + 1}/{tries}: {url} ({e})", file=sys.stderr)
            time.sleep(5 * (i + 1))
    if required:
        raise RuntimeError(f"無法取得 {url}")
    print(f"  略過: {url}", file=sys.stderr)
    return None


def num(s):
    if s is None:
        return None
    s = str(s).replace(",", "").replace("+", "").replace("X", "").replace("x", "").strip()
    if s in ("", "--", "---", "-", "X", "除權息", "除息", "除權"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def roc_to_iso(s):
    s = s.strip().replace("＊", "").replace("*", "")
    if "/" in s and len(s.split("/")[0]) == 4:  # 2026/12/01
        y, m, d = s.split("/")
        return f"{int(y):04d}-{int(m):02d}-{int(d):02d}"
    y, m, d = s.split("/")
    return f"{int(y) + 1911:04d}-{int(m):02d}-{int(d):02d}"


def load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def save(path, obj, compact=True):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        if compact:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(obj, f, ensure_ascii=False, indent=1)
        f.write("\n")
    os.replace(tmp, path)


def months_from(start, end):
    y, m = start.year, start.month
    while (y, m) <= (end.year, end.month):
        yield date(y, m, 1)
        m += 1
        if m > 12:
            y, m = y + 1, 1


# ---------------------------------------------------------------- 資料抓取

def fetch_month(code, market, d):
    """回傳該月日線 [[iso, o, h, l, c, 成交股數], ...]；查詢失敗回傳 None"""
    bars = []
    if market == "twse":
        j = get_json(f"https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date={d:%Y%m01}&stockNo={code}&response=json", required=False)
        if j is None:
            return None
        if j.get("stat") != "OK":
            return bars
        for r in j.get("data", []):
            o, h, l, c, v = num(r[3]), num(r[4]), num(r[5]), num(r[6]), num(r[1])
            if c is None:
                continue
            bars.append([roc_to_iso(r[0]), o or c, h or c, l or c, c, int(v or 0), num(r[7])])
    else:
        j = get_json(f"https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?code={code}&date={d:%Y/%m/01}&id=&response=json", required=False)
        if j is None:
            return None
        tables = j.get("tables") or []
        for r in (tables[0].get("data", []) if tables else []):
            o, h, l, c, v = num(r[3]), num(r[4]), num(r[5]), num(r[6]), num(r[1])
            if c is None:
                continue
            bars.append([roc_to_iso(r[0]), o or c, h or c, l or c, c, int((v or 0) * 1000), num(r[7])])  # 仟股→股
    return bars


def update_bars(code, market, today):
    """日線快取：記住已抓齊的月份（done），沒抓到的月份下次再補，避免中間缺資料"""
    path = os.path.join(HIST, f"{code}.json")
    h = load(path, {})
    if h.get("market") not in (None, market) or any(len(b) < 7 for b in h.get("bars", [])):
        h = {}  # 舊格式（沒有漲跌價差）整批重抓
    bars = {b[0]: b for b in h.get("bars", [])}
    done = set(h.get("done", []))
    first = date(today.year, today.month, 1) - timedelta(days=31 * MONTHS_BACK)
    first = date(first.year, first.month, 1)
    this_m = f"{today:%Y-%m}"
    prev = date(today.year, today.month, 1) - timedelta(days=1)
    for m in months_from(first, today):
        key = f"{m:%Y-%m}"
        # 已完成的舊月份不重抓；本月與上個月每次都重抓（上月底資料可能晚到）
        if key in done and key not in (this_m, f"{prev:%Y-%m}"):
            continue
        got = fetch_month(code, market, m)
        if got is None:
            continue
        for b in got:
            bars[b[0]] = b
        if key != this_m:
            done.add(key)
    keep_from = first.isoformat()
    out = [bars[k] for k in sorted(bars) if k >= keep_from]
    h.update({"code": code, "market": market, "bars": out,
              "done": sorted(k for k in done if k >= f"{first:%Y-%m}")})
    save(path, h)
    return out


def fetch_index_bars(today):
    path = os.path.join(HIST, "_index.json")
    h = load(path, {})
    res = {}
    for key in ("taiex", "otc"):
        bars = {b[0]: b for b in h.get(key, [])}
        start = date(today.year, today.month, 1) - timedelta(days=31 * 7)
        if bars:
            ld = date.fromisoformat(max(bars))
            start = date(ld.year, ld.month, 1)
        for m in months_from(start, today):
            if key == "taiex":
                j = get_json(f"https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST?date={m:%Y%m01}&response=json", required=False) or {}
                rows = j.get("data", []) if j.get("stat") == "OK" else []
                for r in rows:
                    o, hi, lo, c = num(r[1]), num(r[2]), num(r[3]), num(r[4])
                    if c:
                        bars[roc_to_iso(r[0])] = [roc_to_iso(r[0]), o, hi, lo, c, 0]
            else:
                j = get_json(f"https://www.tpex.org.tw/www/zh-tw/indexInfo/inx?date={m:%Y/%m/01}&id=&response=json", required=False) or {}
                tables = j.get("tables") or []
                for r in (tables[0].get("data", []) if tables else []):
                    o, hi, lo, c = num(r[1]), num(r[2]), num(r[3]), num(r[4])
                    if c:
                        bars[roc_to_iso(r[0])] = [roc_to_iso(r[0]), o, hi, lo, c, 0]
        keep_from = (today - timedelta(days=31 * 8)).isoformat()
        res[key] = [bars[k] for k in sorted(bars) if k >= keep_from]
    if res["taiex"]:
        save(path, res)
    return res


_INST_DAY = {}


def fetch_inst_day(d):
    """一天的全市場三大法人：(上市 {代號: [外資, 投信, 自營商, 合計]}, 上櫃 {...})（單位：股）。
    資料還沒公布或查詢失敗時該市場回傳 None，呼叫端下次再補，避免記成 0。"""
    if d in _INST_DAY:
        return _INST_DAY[d]
    dd = date.fromisoformat(d)
    tw = tp = None
    j = get_json(f"https://www.twse.com.tw/rwd/zh/fund/T86?date={dd:%Y%m%d}&selectType=ALLBUT0999&response=json", tries=3, required=False) or {}
    if j.get("stat") == "OK" and j.get("data"):
        tw = {}
        for r in j["data"]:
            f = (num(r[4]) or 0) + (num(r[7]) or 0)
            tw[r[0].strip()] = [int(f), int(num(r[10]) or 0), int(num(r[11]) or 0), int(num(r[18]) or 0)]
    j = get_json(f"https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date={dd:%Y/%m/%d}&response=json", required=False) or {}
    tables = j.get("tables") or []
    if tables and tables[0].get("data"):
        tp = {r[0].strip(): [int(num(r[10]) or 0), int(num(r[13]) or 0), int(num(r[22]) or 0), int(num(r[23]) or 0)]
              for r in tables[0]["data"]}
    _INST_DAY[d] = (tw, tp)
    return tw, tp


def update_inst(codes, markets, trading_days):
    """觀察清單的三大法人：{日期: {代號: [外資, 投信, 自營商, 合計]}}（單位：股），保留 30 個交易日"""
    path = os.path.join(HIST, "_inst.json")
    cache = load(path, {})
    days = trading_days[-INST_DAYS:]
    days_fetch = days[-12:] if len(cache) < 5 else days  # 第一次只補最近 12 天，避免一次查太多被封鎖
    for d in days_fetch:
        have = cache.get(d, {})
        if d in cache and all(c in have for c in codes):
            continue
        tw, tp = fetch_inst_day(d)
        need_tw = any(markets[c] == "twse" for c in codes)
        need_tp = any(markets[c] == "tpex" for c in codes)
        if (need_tw and tw is None) or (need_tp and tp is None):
            continue  # 這天沒抓齊，下次再補
        row = dict(have)
        for c in codes:
            src = tw if markets[c] == "twse" else tp
            row[c] = (src or {}).get(c, [0, 0, 0, 0])  # 當天沒有法人買賣記 0
        cache[d] = row
        save(path, cache)
    cache = {d: cache[d] for d in sorted(cache) if d in days}
    save(path, cache)
    return cache


STOCK_CODE = re.compile(r"^(\d{4}|00\d{2,4}[A-Z]?)$")  # 一般股票與 ETF（排除權證等）


def update_inst_all(trading_days, n=5):
    """全市場近 n 個交易日的三大法人，給 App 的「查詢任一股票」用"""
    path = os.path.join(HIST, "_inst_all.json")
    cache = load(path, {})
    days = trading_days[-n:]
    for d in days:
        if d in cache:
            continue
        tw, tp = fetch_inst_day(d)
        if tw is None or tp is None:
            continue
        cache[d] = {c: v for c, v in {**tp, **tw}.items() if STOCK_CODE.match(c)}
    cache = {d: cache[d] for d in sorted(cache) if d in days}
    save(path, cache)
    return cache


def fetch_valuation():
    out = {}
    try:
        for r in get_json("https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL"):
            out[r["Code"]] = {"pe": num(r.get("PEratio")), "yield": num(r.get("DividendYield")), "pb": num(r.get("PBratio"))}
    except RuntimeError as e:
        print("本益比（上市）取得失敗", e, file=sys.stderr)
    try:
        for r in get_json("https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis"):
            out[r["SecuritiesCompanyCode"]] = {"pe": num(r.get("PriceEarningRatio")), "yield": num(r.get("YieldRatio")), "pb": num(r.get("PriceBookRatio"))}
    except RuntimeError as e:
        print("本益比（上櫃）取得失敗", e, file=sys.stderr)
    return out


def fetch_revenue():
    out = {}
    for url in ("https://openapi.twse.com.tw/v1/opendata/t187ap05_L",
                "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O"):
        try:
            for r in get_json(url):
                ym = str(r.get("資料年月", ""))
                out[r["公司代號"]] = {
                    "month": f"{int(ym[:-2]) + 1911}-{ym[-2:]}" if len(ym) >= 4 else ym,
                    "rev": num(r.get("營業收入-當月營收")),
                    "yoy": num(r.get("營業收入-去年同月增減(%)")),
                    "mom": num(r.get("營業收入-上月比較增減(%)")),
                    "cumYoy": num(r.get("累計營業收入-前期比較增減(%)")),
                    "industry": r.get("產業別"),
                    "note": (r.get("備註") or "").strip(" -"),
                }
        except RuntimeError as e:
            print("月營收取得失敗", url, e, file=sys.stderr)
    return out


QUOTES = {}  # 代號 → 當日行情（全市場），也用來判斷上市／上櫃


def load_quotes():
    try:
        for r in get_json("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"):
            QUOTES[r["Code"].strip()] = {"m": "twse", "n": r["Name"].strip(), "date": r.get("Date"),
                                        "c": num(r.get("ClosingPrice")), "chg": num(r.get("Change")),
                                        "v": num(r.get("TradeVolume"))}
    except RuntimeError:
        pass
    try:
        for r in get_json("https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes"):
            c = r["SecuritiesCompanyCode"].strip()
            if c in QUOTES:
                continue
            QUOTES[c] = {"m": "tpex", "n": r["CompanyName"].strip(), "date": r.get("Date"),
                         "c": num(r.get("Close")), "chg": num(r.get("Change")), "v": num(r.get("TradingShares"))}
    except RuntimeError:
        pass


def resolve_markets(watch):
    """沒指定 market 的股票，用當日全市場行情判斷上市或上櫃，順便補名稱"""
    for s in watch:
        c = s["code"]
        q = QUOTES.get(c)
        if q:
            s["market"], s["name"] = q["m"], q["n"]
        elif "market" not in s:
            h = load(os.path.join(HIST, f"{c}.json"), {})
            s["market"] = h.get("market", "twse")
            s.setdefault("name", c)
    return watch


def build_market(inst_all, val, rev):
    """全市場快照 data/market.json：給 App 搜尋與即時分析用（名稱、收盤、本益比、營收、近 5 日法人）"""
    days = sorted(inst_all)
    rows = []
    for c in sorted(QUOTES):
        if not STOCK_CODE.match(c):
            continue
        q, v, r = QUOTES[c], val.get(c, {}), rev.get(c, {})
        f5 = t5 = d5 = 0
        for d in days:
            x = inst_all[d].get(c)
            if x:
                f5, t5, d5 = f5 + x[0], t5 + x[1], d5 + x[2]
        prev = (q["c"] - q["chg"]) if q["c"] is not None and q["chg"] is not None else None
        pct = round((q["c"] / prev - 1) * 100, 2) if prev else None
        rows.append([c, q["n"], 1 if q["m"] == "tpex" else 0, q["c"], q["chg"], pct, int(q["v"] or 0),
                     v.get("pe"), v.get("pb"), v.get("yield"),
                     r.get("month"), r2(r.get("yoy"), 1), r2(r.get("mom"), 1), r2(r.get("cumYoy"), 1), r.get("industry"),
                     f5, t5, d5])
    qd = {m: next((QUOTES[c]["date"] for c in QUOTES if QUOTES[c]["m"] == m and QUOTES[c]["date"]), None) for m in ("twse", "tpex")}
    out = {"quoteDate": {k: (roc_to_iso(f"{v[:-4]}/{v[-4:-2]}/{v[-2:]}") if v and len(v) == 7 else v) for k, v in qd.items()},
           "instDays": days,
           "fields": ["code", "name", "otc", "close", "chg", "pct", "vol", "pe", "pb", "yield",
                      "revMonth", "revYoy", "revMom", "revCumYoy", "industry", "f5", "t5", "d5"],
           "rows": rows}
    save(os.path.join(HERE, "market.json"), out)
    print("全市場快照：", len(rows), "檔")


# ---------------------------------------------------------------- 指標

def sma(a, n):
    out, s = [], 0.0
    for i, x in enumerate(a):
        s += x
        if i >= n:
            s -= a[i - n]
        out.append(s / n if i >= n - 1 else None)
    return out


def ema(a, n):
    out, k, e = [], 2 / (n + 1), None
    for x in a:
        e = x if e is None else e + k * (x - e)
        out.append(e)
    return out


def kd(h, l, c, n=9):
    K, D, k, d = [], [], 50.0, 50.0
    for i in range(len(c)):
        lo, hi = min(l[max(0, i - n + 1):i + 1]), max(h[max(0, i - n + 1):i + 1])
        rsv = 50.0 if hi == lo else (c[i] - lo) / (hi - lo) * 100
        k = k * 2 / 3 + rsv / 3
        d = d * 2 / 3 + k / 3
        K.append(k)
        D.append(d)
    return K, D


def rsi(c, n=14):
    out, ag, al = [None], 0.0, 0.0
    for i in range(1, len(c)):
        ch = c[i] - c[i - 1]
        g, lo = max(ch, 0), max(-ch, 0)
        if i <= n:
            ag += g / n
            al += lo / n
        else:
            ag = (ag * (n - 1) + g) / n
            al = (al * (n - 1) + lo) / n
        out.append(None if i < n else (100.0 if al == 0 else 100 - 100 / (1 + ag / al)))
    return out


def atr(h, l, c, n=14):
    out, a = [], None
    for i in range(len(c)):
        tr = h[i] - l[i] if i == 0 else max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1]))
        a = tr if a is None else (a * (n - 1) + tr) / n
        out.append(a)
    return out


def std(a, n):
    out = []
    for i in range(len(a)):
        if i < n - 1:
            out.append(None)
            continue
        w = a[i - n + 1:i + 1]
        m = sum(w) / n
        out.append((sum((x - m) ** 2 for x in w) / n) ** 0.5)
    return out


def tick(p):
    return 0.01 if p < 10 else 0.05 if p < 50 else 0.1 if p < 100 else 0.5 if p < 500 else 1 if p < 1000 else 5


def rp(p, mode="near"):
    """依台股升降單位取價"""
    if p is None:
        return None
    t = tick(p)
    q = p / t
    q = round(q) if mode == "near" else (int(q) if mode == "down" else -int(-q))
    return round(q * t, 2)


def r2(x, n=2):
    return None if x is None else round(x, n)


def trend_of(bars):
    if len(bars) < 60:
        return None
    c = [b[4] for b in bars]
    m20, m60 = sma(c, 20), sma(c, 60)
    up = c[-1] > m20[-1] and c[-1] > m60[-1]
    dn = c[-1] < m20[-1] and c[-1] < m60[-1]
    return {"close": c[-1], "chg": r2(c[-1] - c[-2]), "pct": r2((c[-1] / c[-2] - 1) * 100),
            "ma20": r2(m20[-1]), "ma60": r2(m60[-1]), "date": bars[-1][0],
            "state": "多頭" if up else "空頭" if dn else "盤整",
            "ret20": r2((c[-1] / c[-21] - 1) * 100)}


def adjust(raw):
    """還原權值：用官方漲跌價差推回參考價，除權息、減資、面額變更（如國巨*）當天之前的價格依比例調整，
    讓均線與高低點前後一致。最新一天的價格維持原樣。"""
    bars = [list(b[:6]) for b in raw]
    pf, vf, events = 1.0, 1.0, []
    for i in range(len(raw) - 1, 0, -1):
        c, prev = raw[i][4], raw[i - 1][4]
        chg = raw[i][6] if len(raw[i]) > 6 else None
        if chg is not None:
            f = (c - chg) / prev if prev else 1.0
        elif prev and abs(c / prev - 1) > 0.105:  # 沒有漲跌價差時，只處理超過漲跌幅限制的跳空
            f = raw[i][1] / prev
        else:
            f = 1.0
        if f <= 0 or abs(f - 1) < 0.002:
            f = 1.0
        if f != 1.0:
            events.append([raw[i][0], round(f, 4)])
            pf *= f
            if f < 0.8 or f > 1.25:  # 股數改變（分割、減資）才調整成交量
                vf *= f
        if pf != 1.0 and i - 1 >= 0:
            b = bars[i - 1]
            bars[i - 1] = [b[0], b[1] * pf, b[2] * pf, b[3] * pf, b[4] * pf, round(b[5] / vf)]
    return bars, events


def analyze(s, raw, inst, val, rev, market_trend):
    bars, adj_events = adjust(raw)
    c = [b[4] for b in bars]
    h = [b[2] for b in bars]
    l = [b[3] for b in bars]
    v = [b[5] for b in bars]
    n = len(c)
    if n < 30:
        return None
    ma = {k: sma(c, k) for k in (5, 10, 20, 60, 120)}
    K, D = kd(h, l, c)
    e12, e26 = ema(c, 12), ema(c, 26)
    dif = [a - b for a, b in zip(e12, e26)]
    dea = ema(dif, 9)
    osc = [a - b for a, b in zip(dif, dea)]
    R = rsi(c)
    A = atr(h, l, c)
    sd = std(c, 20)
    vma20 = sma(v, 20)
    last, prev = c[-1], c[-2]
    a = A[-1]
    m20, m60, m120 = ma[20][-1], ma[60][-1], ma[120][-1]
    i5 = max(0, n - 6)
    m20_up = m20 is not None and ma[20][i5] is not None and m20 > ma[20][i5]
    hi250, lo250 = max(h[-250:]), min(l[-250:])
    hi20, lo10, lo20 = max(h[-20:]), min(l[-10:]), min(l[-20:])
    vol_ratio = v[-1] / vma20[-1] if vma20[-1] else None
    avg_lots = (vma20[-1] or 0) / 1000

    score, reasons = 0, []

    def add(pts, text):
        nonlocal score
        score += pts
        reasons.append({"pts": pts, "text": text})

    # 趨勢
    if m20 is not None:
        add(1 if last > m20 else -1, f"收盤{'站上' if last > m20 else '跌破'}月線（MA20 {m20:.2f}）")
        add(1 if m20_up else -1, f"月線{'上彎' if m20_up else '下彎'}")
    if m60 is not None:
        add(1 if last > m60 else -1, f"收盤{'在' if last > m60 else '在'}季線（MA60 {m60:.2f}）{'之上' if last > m60 else '之下'}")
    if m120 is not None and m60 is not None and m20 is not None:
        if last > m20 > m60 > m120:
            add(1, "均線多頭排列（月>季>半年）")
        elif last < m20 < m60 < m120:
            add(-1, "均線空頭排列（月<季<半年）")
    # 動能
    if osc[-1] > 0 and osc[-1] > osc[-2]:
        add(1, "MACD 柱狀體翻紅且擴大")
    elif osc[-1] < 0 and osc[-1] < osc[-2]:
        add(-1, "MACD 柱狀體翻綠且擴大")
    elif osc[-1] > 0:
        reasons.append({"pts": 0, "text": "MACD 紅柱縮短，上漲動能減弱"})
    else:
        reasons.append({"pts": 0, "text": "MACD 綠柱縮短，下跌動能減弱"})
    cross_up = any(K[i] > D[i] and K[i - 1] <= D[i - 1] for i in range(n - 3, n))
    cross_dn = any(K[i] < D[i] and K[i - 1] >= D[i - 1] for i in range(n - 3, n))
    if cross_up and K[-1] < 50:
        add(1, f"KD 低檔黃金交叉（K {K[-1]:.0f}）")
    elif cross_dn and K[-1] > 50:
        add(-1, f"KD 高檔死亡交叉（K {K[-1]:.0f}）")
    if K[-1] > 85:
        reasons.append({"pts": 0, "text": f"KD 過熱（K {K[-1]:.0f}），追高風險大"})
    elif K[-1] < 15:
        reasons.append({"pts": 0, "text": f"KD 超賣（K {K[-1]:.0f}），留意止跌訊號"})
    if R[-1] is not None:
        if R[-1] > 78:
            add(-1, f"RSI {R[-1]:.0f} 過熱")
        elif R[-1] < 25:
            add(1, f"RSI {R[-1]:.0f} 超賣，易有反彈")
    # 量
    if vol_ratio and vol_ratio > 1.8:
        if last > prev:
            add(1, f"帶量上漲（成交量為 20 日均量 {vol_ratio:.1f} 倍）")
        elif last < prev:
            add(-1, f"帶量下跌（成交量為 20 日均量 {vol_ratio:.1f} 倍）")
    # 突破／跌破
    if last >= max(h[-61:-1]):
        add(1, "收盤創近 3 個月新高")
    elif last <= min(l[-61:-1]):
        add(-1, "收盤創近 3 個月新低")
    # 法人
    days = sorted(inst)[-5:]
    f5 = sum(inst[d].get(s["code"], [0] * 4)[0] for d in days)
    t5 = sum(inst[d].get(s["code"], [0] * 4)[1] for d in days)
    d5 = sum(inst[d].get(s["code"], [0] * 4)[2] for d in days)
    ft5 = f5 + t5
    base = (vma20[-1] or 1) * 5
    ratio = ft5 / base
    if ratio > 0.12:
        add(2, f"外資＋投信近 5 日大買 {ft5 / 1000:,.0f} 張（占成交量 {ratio * 100:.0f}%）")
    elif ratio > 0.04:
        add(1, f"外資＋投信近 5 日買超 {ft5 / 1000:,.0f} 張")
    elif ratio < -0.12:
        add(-2, f"外資＋投信近 5 日大賣 {-ft5 / 1000:,.0f} 張（占成交量 {-ratio * 100:.0f}%）")
    elif ratio < -0.04:
        add(-1, f"外資＋投信近 5 日賣超 {-ft5 / 1000:,.0f} 張")
    trust_streak = 0
    for d in reversed(sorted(inst)):
        x = inst[d].get(s["code"], [0] * 4)[1]
        if x > 0 and trust_streak >= 0:
            trust_streak += 1
        elif x < 0 and trust_streak <= 0:
            trust_streak -= 1
        else:
            break
    if trust_streak >= 3:
        reasons.append({"pts": 0, "text": f"投信連 {trust_streak} 日買超"})
    elif trust_streak <= -3:
        reasons.append({"pts": 0, "text": f"投信連 {-trust_streak} 日賣超"})
    # 基本面
    vv = val.get(s["code"], {})
    rv = rev.get(s["code"], {})
    if rv.get("yoy") is not None:
        y = rv["yoy"]
        if y > 20:
            add(1, f"{rv['month']} 營收年增 {y:.0f}%")
        elif y < -20:
            add(-1, f"{rv['month']} 營收年減 {-y:.0f}%")
    pe = vv.get("pe")
    if s["code"].startswith("00"):  # ETF 沒有本益比，不評
        pass
    elif pe is None or pe == 0:
        add(-1, "近四季未獲利（無本益比）")
    elif pe < 12:
        add(1, f"本益比 {pe:.1f} 偏低")
    elif pe > 45:
        add(-1, f"本益比 {pe:.1f} 偏高")
    # 大盤
    mt = market_trend.get("otc" if s["market"] == "tpex" else "taiex")
    if mt:
        name = "櫃買指數" if s["market"] == "tpex" else "加權指數"
        if mt["state"] == "多頭":
            add(1, f"{name}在月線、季線之上")
        elif mt["state"] == "空頭":
            add(-1, f"{name}跌破月線、季線")

    if score >= 5:
        signal = "偏多"
    elif score >= 2:
        signal = "中性偏多"
    elif score >= -1:
        signal = "中性"
    elif score >= -4:
        signal = "中性偏空"
    else:
        signal = "偏空"

    # 參考價位（波段）
    extended = m20 is not None and last - m20 > 2 * a
    if m20 is not None and last > m20:
        buy_lo = max(m20, last - 2 * a)
        buy_hi = (m20 + a) if extended else last
        plan = "等回檔到月線附近再分批買" if extended else "現價到月線之間可分批買"
    else:
        trig = m20 if m20 is not None else last + a
        buy_lo, buy_hi = trig, trig + a
        plan = f"先觀望，收盤站回月線 {rp(trig):g} 再考慮進場"
    stop = min(lo10, buy_lo) - 0.5 * a
    stop = max(stop, buy_lo - 3 * a)
    t1 = hi20 if hi20 > last + a else last + 3 * a
    t2 = hi250 if hi250 > t1 + a else t1 + 2 * a
    trail = max(ma[10][-1] or 0, last - 2.5 * a)

    warn = []
    if avg_lots < 300:
        warn.append(f"成交量很小（20 日均量約 {avg_lots:,.0f} 張），掛單買賣可能不易成交，價格也容易被少數單子拉動")
    if vv.get("yield") and vv["yield"] > 15:
        warn.append(f"官方資料殖利率 {vv['yield']:.1f}% 異常高，多半是減資退還股款或一次性配發，不代表每年都有")
    if a / last > 0.05:
        warn.append(f"波動很大（每日平均振幅約 {a / last * 100:.1f}%），部位要比平常小")

    bars_out = [[b[0], r2(b[1]), r2(b[2]), r2(b[3]), r2(b[4]), b[5]] for b in bars[-130:]]
    big = [e for e in adj_events if e[1] < 0.8 or e[1] > 1.25]
    if big:
        warn.append(f"{big[0][0]} 有減資、面額變更或分割（價格換算比例 {big[0][1]}），之前的股價已換算成現在的基準，請勿與舊報價直接比較")
    ma_out = {str(k): [r2(x) for x in ma[k][-130:]] for k in (5, 20, 60)}
    inst_series = [[d] + inst[d].get(s["code"], [0, 0, 0, 0]) for d in sorted(inst)[-20:]]

    return {
        "code": s["code"], "name": s["name"], "market": s["market"],
        "industry": rv.get("industry"),
        "last": {"date": bars[-1][0], "close": last, "chg": r2(last - prev), "pct": r2((last / prev - 1) * 100),
                 "open": bars[-1][1], "high": bars[-1][2], "low": bars[-1][3], "vol": v[-1]},
        "ind": {"ma5": r2(ma[5][-1]), "ma10": r2(ma[10][-1]), "ma20": r2(m20), "ma60": r2(m60), "ma120": r2(m120),
                "k": r2(K[-1], 1), "d": r2(D[-1], 1), "dif": r2(dif[-1], 3), "dea": r2(dea[-1], 3), "osc": r2(osc[-1], 3),
                "rsi": r2(R[-1], 1), "atr": r2(a), "atrPct": r2(a / last * 100),
                "bbUp": r2(m20 + 2 * sd[-1]) if m20 else None, "bbLo": r2(m20 - 2 * sd[-1]) if m20 else None,
                "volRatio": r2(vol_ratio), "avgLots20": round(avg_lots),
                "hi250": r2(hi250), "lo250": r2(lo250), "hi20": r2(hi20), "lo20": r2(lo20),
                "ret5": r2((last / c[-6] - 1) * 100), "ret20": r2((last / c[-21] - 1) * 100),
                "ret60": r2((last / c[-61] - 1) * 100) if n > 61 else None,
                "fromHi250": r2((last / hi250 - 1) * 100)},
        "inst": {"f5": f5, "t5": t5, "d5": d5, "trustStreak": trust_streak, "series": inst_series},
        "fund": {"pe": pe, "pb": vv.get("pb"), "yield": vv.get("yield"),
                 "revMonth": rv.get("month"), "revYoy": r2(rv.get("yoy"), 1), "revMom": r2(rv.get("mom"), 1),
                 "revCumYoy": r2(rv.get("cumYoy"), 1), "revNote": rv.get("note") or None},
        "score": score, "signal": signal, "reasons": reasons, "warnings": warn,
        "levels": {"plan": plan, "buyLo": rp(buy_lo, "down"), "buyHi": rp(buy_hi, "up"), "stop": rp(stop, "down"),
                   "target1": rp(t1), "target2": rp(t2), "trail": rp(trail, "down")},
        "bars": bars_out, "ma": ma_out,
    }


def main():
    today = datetime.now(TW).date()
    os.makedirs(HIST, exist_ok=True)
    wl = load(os.path.join(HERE, "watchlist.json"), {"stocks": []})
    load_quotes()
    watch = resolve_markets([dict(s) for s in wl["stocks"]])
    print("觀察清單：", ", ".join(f"{s['code']} {s['name']}({s['market']})" for s in watch))

    idx = fetch_index_bars(today)
    trading_days = [b[0] for b in idx["taiex"]]
    market_trend = {k: trend_of(v) for k, v in idx.items()}

    codes = [s["code"] for s in watch]
    markets = {s["code"]: s["market"] for s in watch}
    inst = update_inst(set(codes), markets, trading_days)
    inst_all = update_inst_all(trading_days)
    val = fetch_valuation()
    rev = fetch_revenue()
    if QUOTES:
        build_market(inst_all, val, rev)

    stocks = []
    for s in watch:
        print("處理", s["code"], s["name"])
        try:
            bars = update_bars(s["code"], s["market"], today)
        except RuntimeError as e:
            print("  失敗", e, file=sys.stderr)
            continue
        r = analyze(s, bars, inst, val, rev, market_trend)
        if r:
            stocks.append(r)
            print(f"  {r['last']['date']} 收 {r['last']['close']}  分數 {r['score']:+d} {r['signal']}")

    if not stocks:
        print("沒有任何股票資料，不更新", file=sys.stderr)
        sys.exit(1)
    data_date = max(s["last"]["date"] for s in stocks)
    out = {"dataDate": data_date, "builtAt": datetime.now(TW).isoformat(timespec="minutes"),
           "market": market_trend, "stocks": stocks}
    save(os.path.join(HERE, "stocks.json"), out)
    print("完成：", data_date, len(stocks), "檔")


if __name__ == "__main__":
    main()
