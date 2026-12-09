import { CURRENCIES } from './config.js';

/** Split an integer `total` across weighted keys using the largest-remainder method so the parts always sum exactly. */
export function allocate(total, weights) {
  const keys = Object.keys(weights);
  const sumW = keys.reduce((s, k) => s + weights[k], 0);
  if (!Number.isInteger(total) || total < 0 || sumW <= 0) {
    return Object.fromEntries(keys.map((k) => [k, 0]));
  }
  const parts = keys.map((k) => {
    const raw = (total * weights[k]) / sumW;
    return { k, n: Math.floor(raw), frac: raw - Math.floor(raw) };
  });
  const left = total - parts.reduce((s, p) => s + p.n, 0);
  [...parts].sort((a, b) => b.frac - a.frac).slice(0, left).forEach((p) => { p.n += 1; });
  return Object.fromEntries(parts.map((p) => [p.k, p.n]));
}

export function formatMoney(amount, currency) {
  const cfg = CURRENCIES[currency] ?? CURRENCIES.INR;
  return new Intl.NumberFormat(cfg.locale, { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);
}

export const toINR = (amount, currency) => amount / (CURRENCIES[currency]?.rate ?? 1);
export const fromINR = (inr, currency) => Math.ceil(inr * (CURRENCIES[currency]?.rate ?? 1));
