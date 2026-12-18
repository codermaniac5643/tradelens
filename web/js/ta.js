/* Indicator maths: pure functions over arrays (null = no value). Same conventions as indicators.py:
   SMA/EMA are "warm" (null until `period` values), EMA uses adjust=False (seeded with the first value). */
"use strict";
const TA = (() => {
  const isNum = (v) => v !== null && v !== undefined && Number.isFinite(v);
  const nulls = (n) => new Array(n).fill(null);

  function sma(src, n) {
    const out = nulls(src.length);
    let sum = 0, cnt = 0;
    const win = [];
    for (let i = 0; i < src.length; i++) {
      const v = src[i];
      if (!isNum(v)) { win.length = 0; sum = 0; cnt = 0; continue; }
      win.push(v); sum += v; cnt++;
      if (win.length > n) sum -= win.shift();
      if (win.length === n) out[i] = sum / n;
    }
    return out;
  }
  function ema(src, n, alpha = 2 / (n + 1)) {
    const out = nulls(src.length);
    let prev = null, cnt = 0;
    for (let i = 0; i < src.length; i++) {
      const v = src[i];
      if (!isNum(v)) continue;
      prev = prev === null ? v : prev + alpha * (v - prev);
      if (++cnt >= n) out[i] = prev;
    }
    return out;
  }
  // Wilder smoothing (RSI / ATR / ADX): seeded with the SMA of the first n values
  function rma(src, n) {
    const out = nulls(src.length);
    let prev = null, cnt = 0, sum = 0;
    for (let i = 0; i < src.length; i++) {
      const v = src[i];
      if (!isNum(v)) continue;
      cnt++;
      if (cnt < n) { sum += v; continue; }
      if (cnt === n) { sum += v; prev = sum / n; } else prev = (prev * (n - 1) + v) / n;
      out[i] = prev;
    }
    return out;
  }
  function stdev(src, n, mean) {
    const out = nulls(src.length);
    for (let i = n - 1; i < src.length; i++) {
      if (!isNum(mean[i])) continue;
      let s = 0;
      for (let k = i - n + 1; k <= i; k++) s += (src[k] - mean[i]) ** 2;
      out[i] = Math.sqrt(s / n);
    }
    return out;
  }
  const highest = (src, n) => src.map((_, i) => (i < n - 1 ? null : Math.max(...src.slice(i - n + 1, i + 1))));
  const lowest = (src, n) => src.map((_, i) => (i < n - 1 ? null : Math.min(...src.slice(i - n + 1, i + 1))));
  const zip = (a, b, f) => a.map((x, i) => (isNum(x) && isNum(b[i]) ? f(x, b[i]) : null));

  function trueRange(P) {
    return P.close.map((_, i) => (i === 0 ? P.high[0] - P.low[0]
      : Math.max(P.high[i] - P.low[i], Math.abs(P.high[i] - P.close[i - 1]), Math.abs(P.low[i] - P.close[i - 1]))));
  }
  const source = (P, s) => {
    switch (s) {
      case "open": return P.open; case "high": return P.high; case "low": return P.low;
      case "hl2": return P.high.map((h, i) => (h + P.low[i]) / 2);
      case "hlc3": return P.high.map((h, i) => (h + P.low[i] + P.close[i]) / 3);
      case "ohlc4": return P.high.map((h, i) => (P.open[i] + h + P.low[i] + P.close[i]) / 4);
      default: return P.close;
    }
  };

  const bollinger = (src, n, k) => {
    const mid = sma(src, n), sd = stdev(src, n, mid);
    return { upper: zip(mid, sd, (m, s) => m + k * s), basis: mid, lower: zip(mid, sd, (m, s) => m - k * s) };
  };
  const donchian = (P, n) => {
    const up = highest(P.high, n), lo = lowest(P.low, n);
    return { upper: up, mid: zip(up, lo, (a, b) => (a + b) / 2), lower: lo };
  };
  const keltner = (P, n, mult, atrN) => {
    const mid = ema(P.close, n), a = rma(trueRange(P), atrN);
    return { upper: zip(mid, a, (m, x) => m + mult * x), basis: mid, lower: zip(mid, a, (m, x) => m - mult * x) };
  };
  function supertrend(P, n, mult) {
    const atr = rma(trueRange(P), n), N = P.close.length;
    const up = nulls(N), dn = nulls(N);
    let fu = null, fl = null, trend = 1;
    for (let i = 0; i < N; i++) {
      if (!isNum(atr[i])) continue;
      const hl2 = (P.high[i] + P.low[i]) / 2, bu = hl2 + mult * atr[i], bl = hl2 - mult * atr[i];
      const pc = i > 0 ? P.close[i - 1] : P.close[i];
      fu = fu === null || bu < fu || pc > fu ? bu : fu;
      fl = fl === null || bl > fl || pc < fl ? bl : fl;
      if (trend === 1 && P.close[i] < fl) trend = -1; else if (trend === -1 && P.close[i] > fu) trend = 1;
      if (trend === 1) up[i] = fl; else dn[i] = fu;
    }
    return { up, down: dn };
  }
  function rsi(src, n) {
    const g = src.map((v, i) => (i === 0 ? null : Math.max(v - src[i - 1], 0)));
    const l = src.map((v, i) => (i === 0 ? null : Math.max(src[i - 1] - v, 0)));
    const ag = rma(g, n), al = rma(l, n);
    return { rsi: zip(ag, al, (a, b) => (b === 0 ? 100 : 100 - 100 / (1 + a / b))) };
  }
  function macd(src, fast, slow, sig) {
    const m = zip(ema(src, fast), ema(src, slow), (a, b) => a - b);
    const s = ema(m, sig);
    return { macd: m, signal: s, hist: zip(m, s, (a, b) => a - b) };
  }
  function stoch(P, n, smoothK, d) {
    const hh = highest(P.high, n), ll = lowest(P.low, n);
    const raw = P.close.map((c, i) => (isNum(hh[i]) ? (hh[i] === ll[i] ? 50 : ((c - ll[i]) / (hh[i] - ll[i])) * 100) : null));
    const k = sma(raw, smoothK);
    return { k, d: sma(k, d) };
  }
  const atr = (P, n) => ({ atr: rma(trueRange(P), n) });
  function adx(P, n) {
    const N = P.close.length, pdm = nulls(N), mdm = nulls(N);
    for (let i = 1; i < N; i++) {
      const u = P.high[i] - P.high[i - 1], dn = P.low[i - 1] - P.low[i];
      pdm[i] = u > dn && u > 0 ? u : 0; mdm[i] = dn > u && dn > 0 ? dn : 0;
    }
    const tr = rma(trueRange(P).map((v, i) => (i === 0 ? null : v)), n);
    const pdi = zip(rma(pdm, n), tr, (a, b) => (b ? (100 * a) / b : 0)), mdi = zip(rma(mdm, n), tr, (a, b) => (b ? (100 * a) / b : 0));
    const dx = zip(pdi, mdi, (a, b) => (a + b ? (100 * Math.abs(a - b)) / (a + b) : 0));
    return { adx: rma(dx, n), plus: pdi, minus: mdi };
  }
  function obv(P) {
    let acc = 0;
    return { obv: P.close.map((c, i) => (i === 0 ? (acc = 0) : (acc += c > P.close[i - 1] ? P.volume[i] || 0 : c < P.close[i - 1] ? -(P.volume[i] || 0) : 0))) };
  }
  const roc = (src, n) => ({ roc: src.map((v, i) => (i < n || !src[i - n] ? null : (v / src[i - n] - 1) * 100)) });

  function heikinAshi(P) {
    const N = P.close.length, o = new Array(N), c = new Array(N), h = new Array(N), l = new Array(N);
    for (let i = 0; i < N; i++) {
      c[i] = (P.open[i] + P.high[i] + P.low[i] + P.close[i]) / 4;
      o[i] = i === 0 ? (P.open[0] + P.close[0]) / 2 : (o[i - 1] + c[i - 1]) / 2;
      h[i] = Math.max(P.high[i], o[i], c[i]); l[i] = Math.min(P.low[i], o[i], c[i]);
    }
    return { open: o, high: h, low: l, close: c };
  }

  return { isNum, sma, ema, rma, stdev, source, bollinger, donchian, keltner, supertrend, rsi, macd, stoch, atr, adx, obv, roc, heikinAshi };
})();
if (typeof module !== "undefined") module.exports = TA;   // node tests
