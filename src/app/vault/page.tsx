'use client'

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../supabaseClient';
import { Monitor, Package, BarChart3, Lock, CheckCircle2, Copy, X, Building2, Calendar, Users, Clock, IndianRupee, ArrowDownToLine, TrendingUp, TrendingDown, AlertCircle, Gamepad2 } from 'lucide-react';

// =====================================================================
//  GAMERARENA MASTER VAULT — ONE NUMBER, ONE DEFINITION
//
//  Total Sales      = what was played / sold, counted on the day it happened
//                     (gaming + F&B + memberships + other income).
//                     Old dues collected later are NEVER counted as sales again.
//  Money Received   = Cash + UPI (+ card/bank transfer) actually received that day,
//                     including old dues collected.
//  Unpaid (Khata)   = the part of a session that was not paid when it was closed.
//  Dues Collected   = money received for an earlier unpaid session.
//  CHECK            = Sales - Unpaid + Dues Collected  must equal  Money Received.
//  No number on this page is rounded to 10. Everything is exact.
// =====================================================================

const IST_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const LEGACY_CUTOFF = '2026-07-18';   // sessions before this date stored F&B inside "total"
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function num(v: any): number {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  const cleaned = String(v).replace(/[^0-9.-]+/g, '');
  const n = cleaned ? parseFloat(cleaned) : 0;
  return isFinite(n) ? n : 0;
}
function inr(n: number): string { return (Math.round((n || 0) * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }
function normName(n: any): string { return String(n || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
function isGuestKey(k: string): boolean { return k === '' || k === 'guest' || k === 'guest user' || k === 'walk-in' || k === 'walkin'; }

function addDays(d: string, n: number): string {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
}
function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = a.split('-').map(Number); const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}
function weekdayOf(d: string): number { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)).getUTCDay(); }
function fmtDay(d: string): string { const [, m, dd] = d.split('-').map(Number); return `${dd} ${MONTHS[m - 1]}`; }
function fmtDayLong(d: string): string { return `${WEEKDAYS[weekdayOf(d)]} ${fmtDay(d)}`; }

// A row's day = its "date" column (YYYY-MM-DD). Only if that is missing/odd do we fall back to created_at.
function dayOf(row: any): string {
  const d = row && row.date ? String(row.date).trim() : '';
  if (/^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
  if (d) { const t = new Date(d); if (!isNaN(t.getTime())) return IST_FMT.format(t); }
  const c = row && row.created_at ? new Date(row.created_at) : null;
  if (c && !isNaN(c.getTime())) return IST_FMT.format(c);
  return '';
}
function hourOf(t: any): number {
  const m = String(t || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return -1;
  let h = parseInt(m[1], 10) % 12;
  if (m[3].toUpperCase() === 'PM') h += 12;
  return h;
}

interface Pay { cash: number; upi: number; other: number; known: boolean; member: boolean }
function parseMethod(raw: any, total: number): Pay {
  let m = String(raw || '').trim();
  let member = false;
  if (m.startsWith('Member[')) {
    member = true;
    const i = m.indexOf('] | ');
    m = i !== -1 ? m.substring(i + 4).trim() : 'Cash';
  }
  if (m.startsWith('Split|')) { const p = m.split('|'); return { cash: num(p[1]), upi: num(p[2]), other: 0, known: true, member }; }
  if (m === 'Cash') return { cash: total, upi: 0, other: 0, known: true, member };
  if (m === 'UPI') return { cash: 0, upi: total, other: 0, known: true, member };
  if (m === 'Credit Card' || m === 'Bank Transfer') return { cash: 0, upi: 0, other: total, known: true, member };
  return { cash: 0, upi: 0, other: 0, known: false, member };
}

interface Sess {
  id: any; date: string; system: string; sysType: string; customer: string; key: string; duration: number;
  game: number; fnb: number; grand: number; cash: number; upi: number; other: number; received: number; unpaid: number;
  known: boolean; member: boolean; isManual: boolean; hour: number; weekday: number; fnbItems: string;
}
interface CafeRow {
  id: any; date: string; kind: string; items: string; rev: number; cost: number; profit: number;
  cash: number; upi: number; other: number; received: number; known: boolean; memType: string;
}
interface Day {
  date: string; sales: number; gaming: number; fnb: number; memberships: number; other: number;
  cash: number; upi: number; otherPay: number; unpaid: number; dues: number; fnbProfit: number;
  sessions: number; hours: number; check: number;
}
const emptyDay = (date: string): Day => ({ date, sales: 0, gaming: 0, fnb: 0, memberships: 0, other: 0, cash: 0, upi: 0, otherPay: 0, unpaid: 0, dues: 0, fnbProfit: 0, sessions: 0, hours: 0, check: 0 });

function sumDays(days: Record<string, Day>, start: string, end: string): Day {
  const t = emptyDay('');
  Object.keys(days).forEach((k: string) => {
    if (k < start || k > end) return;
    const d = days[k];
    t.sales += d.sales; t.gaming += d.gaming; t.fnb += d.fnb; t.memberships += d.memberships; t.other += d.other;
    t.cash += d.cash; t.upi += d.upi; t.otherPay += d.otherPay; t.unpaid += d.unpaid; t.dues += d.dues;
    t.fnbProfit += d.fnbProfit; t.sessions += d.sessions; t.hours += d.hours; t.check += d.check;
  });
  return t;
}

// ---------------------------------------------------------------------
//  ENGINE: turn raw database rows into clean, classified rows + per-day totals
// ---------------------------------------------------------------------
function buildEngine(salesRaw: any[], cafeRaw: any[]) {
  const sessions: Sess[] = [];
  const cafe: CafeRow[] = [];
  const health = { noDate: [] as any[], unknownMethod: [] as any[], overReceived: [] as any[], oddStatus: {} as Record<string, number> };
  const days: Record<string, Day> = {};
  const D = (d: string): Day => days[d] || (days[d] = emptyDay(d));

  salesRaw.forEach((s: any) => {
    const status = String(s.status || '').trim();
    if (['Active', 'Reserved', 'Hold', 'Pending'].includes(status)) return;          // still open: not a finished sale
    if (status !== 'Completed' && status !== '') { health.oddStatus[status] = (health.oddStatus[status] || 0) + 1; return; }
    const date = dayOf(s);
    const customer = String(s.customer_name || s.customer || s.name || 'Guest').trim() || 'Guest';
    if (!date) { health.noDate.push({ kind: 'Session', who: customer, amount: num(s.total) }); return; }

    const legacy = date < LEGACY_CUTOFF;
    const rawTotal = num(s.total ?? s.amount ?? s.total_amount);
    const fnb = num(s.fnb_total);
    const game = legacy ? Math.max(0, rawTotal - fnb) : rawTotal;
    const grand = legacy ? rawTotal : rawTotal + fnb;
    const system = String(s.system || s.system_type || s.console || s.type || '').trim();
    const up = system.toUpperCase();
    const isManual = up === 'MANUAL';
    const sysType = isManual ? 'Manual' : up.includes('PC') ? 'PC' : up.includes('PS') ? 'PS5' : up.includes('SIM') ? 'Racing Sim' : 'Other';

    const pay = parseMethod(s.method, grand);
    const received = pay.cash + pay.upi + pay.other;
    const unpaid = pay.known ? Math.max(0, grand - received) : 0;
    if (!pay.known && grand > 0) health.unknownMethod.push({ kind: 'Session', date, who: customer, amount: grand, method: String(s.method || '(empty)') });
    if (pay.known && received > grand + 0.5) health.overReceived.push({ kind: 'Session', date, who: customer, amount: received - grand });

    sessions.push({
      id: s.id, date, system, sysType, customer, key: normName(customer), duration: num(s.duration ?? s.hours),
      game, fnb, grand, cash: pay.cash, upi: pay.upi, other: pay.other, received, unpaid, known: pay.known,
      member: pay.member, isManual, hour: hourOf(s.entry_time), weekday: weekdayOf(date), fnbItems: String(s.fnb_items || ''),
    });

    const x = D(date);
    x.sales += grand;
    if (isManual) x.other += grand; else { x.gaming += game; x.fnb += fnb; x.sessions += 1; x.hours += num(s.duration ?? s.hours); }
    x.cash += pay.cash; x.upi += pay.upi; x.otherPay += pay.other; x.unpaid += unpaid;
    x.check += grand - unpaid - received;
  });

  cafeRaw.forEach((c: any) => {
    const date = dayOf(c);
    const items = String(c.items || '');
    const rev = num(c.total_revenue ?? c.total ?? c.amount);
    const cost = num(c.total_cost);
    if (!date) { health.noDate.push({ kind: 'Counter / misc', who: items.slice(0, 40), amount: rev }); return; }
    const p = Number(c.profit);
    const profit = isNaN(p) ? rev - cost : p;                        // same rule as the floor's Close Day
    const method = String(c.method || c.payment_method || '').trim();
    const isRetail = items.includes('[Retail]') || c.category === 'Retail' || c.category === 'Merch';
    let kind = 'fnb'; let memType = '';
    if (isRetail) {
      if (items.includes('Khata Paid')) kind = 'khata';
      else if (items.includes('PS5 Membership')) { kind = 'membership'; memType = 'PS5'; }
      else if (items.includes('PC Membership')) { kind = 'membership'; memType = 'PC'; }
      else if (items.includes('Racing Sim Membership')) { kind = 'membership'; memType = 'Racing Sim'; }
      else kind = 'retail';
    } else if (method.toLowerCase() === 'tab' || items.startsWith('[Tab Update]')) kind = 'tab';

    const pay = kind === 'tab' ? { cash: 0, upi: 0, other: 0, known: true, member: false } : parseMethod(method, rev);
    const received = pay.cash + pay.upi + pay.other;
    if (kind !== 'tab' && !pay.known && rev > 0) health.unknownMethod.push({ kind: 'Counter / misc', date, who: items.slice(0, 40), amount: rev, method: method || '(empty)' });
    if (kind !== 'tab' && pay.known && Math.abs(received - rev) > 0.5) health.overReceived.push({ kind: 'Counter / misc', date, who: items.slice(0, 40), amount: received - rev });

    cafe.push({ id: c.id, date, kind, items, rev, cost, profit, cash: pay.cash, upi: pay.upi, other: pay.other, received, known: pay.known, memType });

    const x = D(date);
    if (kind === 'fnb' || kind === 'tab') x.fnbProfit += profit;
    if (kind === 'fnb') { x.sales += rev; x.fnb += rev; }
    else if (kind === 'membership') { x.sales += rev; x.memberships += rev; }
    else if (kind === 'retail') { x.sales += rev; x.other += rev; }
    else if (kind === 'khata') { x.dues += rev; }
    if (kind !== 'tab') {
      x.cash += pay.cash; x.upi += pay.upi; x.otherPay += pay.other;
      x.check += rev - received;                                     // sales (or dues) minus money received
    }
  });

  return { sessions, cafe, days, health };
}

// ---------------------------------------------------------------------
//  PERIODS
// ---------------------------------------------------------------------
interface Range { start: string; end: string; prev: { start: string; end: string } | null }
function firstOfMonth(d: string): string { return d.slice(0, 7) + '-01'; }
function getRange(filter: string, today: string, cs: string, ce: string, firstDate: string): Range {
  const dow = weekdayOf(today);
  const monday = addDays(today, dow === 0 ? -6 : -(dow - 1));
  const len = (a: string, b: string) => daysBetween(a, b) + 1;
  if (filter === 'Today') return { start: today, end: today, prev: { start: addDays(today, -1), end: addDays(today, -1) } };
  if (filter === 'Yesterday') { const y = addDays(today, -1); return { start: y, end: y, prev: { start: addDays(y, -1), end: addDays(y, -1) } }; }
  if (filter === 'This Week') { const n = len(monday, today); const pm = addDays(monday, -7); return { start: monday, end: today, prev: { start: pm, end: addDays(pm, n - 1) } }; }
  if (filter === 'Last Week') { const s = addDays(monday, -7); return { start: s, end: addDays(monday, -1), prev: { start: addDays(s, -7), end: addDays(s, -1) } }; }
  if (filter === 'This Month') {
    const f = firstOfMonth(today); const n = len(f, today);
    const pl = addDays(f, -1); const pf = firstOfMonth(pl);
    const pe = addDays(pf, n - 1);
    return { start: f, end: today, prev: { start: pf, end: pe > pl ? pl : pe } };
  }
  if (filter === 'Last Month') {
    const f = firstOfMonth(today); const le = addDays(f, -1); const ls = firstOfMonth(le);
    const ple = addDays(ls, -1); return { start: ls, end: le, prev: { start: firstOfMonth(ple), end: ple } };
  }
  if (filter === 'Custom Dates' && cs && ce && cs <= ce) {
    const n = len(cs, ce); return { start: cs, end: ce, prev: { start: addDays(cs, -n), end: addDays(cs, -1) } };
  }
  return { start: firstDate && firstDate < today ? firstDate : today, end: today, prev: null };   // Lifetime
}
function listDays(start: string, end: string): string[] {
  const out: string[] = []; if (start > end) return out;
  let d = start; let guard = 0;
  while (d <= end && guard < 4000) { out.push(d); d = addDays(d, 1); guard++; }
  return out;
}

// ---------------------------------------------------------------------
//  ANALYSES
// ---------------------------------------------------------------------
function trendPoints(days: Record<string, Day>, start: string, end: string) {
  const list = listDays(start, end);
  const daily = list.map((d: string) => ({ label: fmtDay(d), value: days[d] ? days[d].sales : 0, date: d }));
  if (daily.length <= 92) {
    return daily.map((p: any, i: number) => {
      const from = Math.max(0, i - 6); const slice = daily.slice(from, i + 1);
      return { label: p.label, value: p.value, avg: slice.reduce((a: number, q: any) => a + q.value, 0) / slice.length, date: p.date };
    });
  }
  const weeks: Record<string, number> = {};
  list.forEach((d: string) => { const dow = weekdayOf(d); const mon = addDays(d, dow === 0 ? -6 : -(dow - 1)); weeks[mon] = (weeks[mon] || 0) + (days[d] ? days[d].sales : 0); });
  return Object.keys(weeks).sort().map((k: string) => ({ label: 'Wk ' + fmtDay(k), value: weeks[k], avg: undefined as number | undefined, date: k }));
}

function heatmap(sess: Sess[]) {
  const sessions: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
  const sales: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
  let minH = 24; let maxH = -1;
  sess.forEach((s: Sess) => {
    if (s.isManual || s.hour < 0) return;
    sessions[s.weekday][s.hour] += 1; sales[s.weekday][s.hour] += s.grand;
    if (s.hour < minH) minH = s.hour; if (s.hour > maxH) maxH = s.hour;
  });
  return { sessions, sales, minH, maxH };
}
function hourLabel(h: number): string { const ap = h >= 12 ? 'PM' : 'AM'; const x = h % 12 === 0 ? 12 : h % 12; return `${x}${ap}`; }

function systemTable(sess: Sess[], calendarDays: number) {
  const m: Record<string, { system: string; sysType: string; sessions: number; hours: number; game: number }> = {};
  sess.forEach((s: Sess) => {
    if (s.isManual) return;
    const k = s.system || 'Unknown';
    const r = m[k] || (m[k] = { system: k, sysType: s.sysType, sessions: 0, hours: 0, game: 0 });
    r.sessions += 1; r.hours += s.duration; r.game += s.game;
  });
  return Object.keys(m).sort().map((k: string) => {
    const r = m[k];
    return { ...r, perHour: r.hours > 0 ? r.game / r.hours : 0, hoursPerDay: calendarDays > 0 ? r.hours / calendarDays : 0 };
  });
}

function weekdayAverages(days: Record<string, Day>, start: string, end: string, today: string) {
  const tot = Array(7).fill(0); const cnt = Array(7).fill(0);
  listDays(start, end > today ? today : end).forEach((d: string) => { const w = weekdayOf(d); cnt[w] += 1; tot[w] += days[d] ? days[d].sales : 0; });
  return WEEKDAYS.map((n: string, i: number) => ({ name: n, avg: cnt[i] > 0 ? tot[i] / cnt[i] : null as number | null, days: cnt[i] }));
}

// F&B ranking from the figures SAVED with each sale. No current prices are used.
// Single-item rows are exact (quantity, revenue and cost as saved at the time).
// Multi-item bills store only one total, so they are reported as bill totals, not split per item.
function fnbRanking(cafeRows: CafeRow[], inventory: any[]) {
  const inv: Record<string, { name: string; category: string; stock: number; cost: number }> = {};
  inventory.forEach((i: any) => {
    const name = String(i.item_name || '').split('|')[0].trim(); if (!name) return;
    inv[name.toLowerCase()] = { name, category: String(i.category || ''), stock: num(i.stock_level), cost: num(i.cost_price) };
  });
  const items: Record<string, { name: string; qty: number; rev: number; cost: number; profit: number; known: boolean }> = {};
  let bills = 0; let billRev = 0; let billProfit = 0;
  cafeRows.forEach((c: CafeRow) => {
    if (c.kind !== 'fnb' && c.kind !== 'tab') return;
    const body = String(c.items || '').replace(/^\s*\[[^\]]*\]\s*/, '');
    const parts = body.split('|').map((t) => t.trim()).filter(Boolean);
    if (parts.length === 0) return;
    if (parts.length > 1) { bills += 1; billRev += c.rev; billProfit += c.profit; return; }
    const m = parts[0].match(/^([+-]?\d+)\s*x\s*(.+)$/i);
    const qty = m ? parseInt(m[1], 10) : 1;
    const name = (m ? m[2] : parts[0]).trim(); if (!name) return;
    const key = name.toLowerCase();
    if (inv[key] && inv[key].category.toLowerCase().startsWith('membership')) return;
    const it = items[key] || (items[key] = { name, qty: 0, rev: 0, cost: 0, profit: 0, known: true });
    it.qty += qty; it.rev += c.rev; it.cost += c.cost; it.profit += c.profit;
  });
  const sold = Object.keys(items).map((k: string) => items[k]);
  // Stock on the shelf: quantity x the cost stored in Inventory (until purchase entries are added)
  const slow = Object.keys(inv).map((k: string) => {
    const m = inv[k];
    if (m.category.toLowerCase().startsWith('membership')) return null;
    return { name: m.name, qty: items[k] ? items[k].qty : 0, stock: m.stock, stockValue: m.stock * m.cost, category: m.category };
  }).filter((x: any) => x !== null) as { name: string; qty: number; stock: number; stockValue: number; category: string }[];
  slow.sort((x, y) => x.qty - y.qty || y.stock - x.stock);
  return { sold, slow, bills, billRev, billProfit };
}

function customerStats(all: Sess[], start: string, end: string, balances: any[], today: string) {
  const dueMap: Record<string, number> = {};
  balances.forEach((b: any) => { const k = normName(b.customer_name); dueMap[k] = (dueMap[k] || 0) + num(b.due_amount); });
  type C = { key: string; names: Record<string, number>; lifeDates: Set<string>; lifeSpent: number; first: string; last: string;
    pDates: Set<string>; pSessions: number; pHours: number; pSpent: number; pFnb: number; sys: Record<string, number> };
  const m: Record<string, C> = {};
  let guestSessions = 0; let guestSpent = 0;
  all.forEach((s: Sess) => {
    if (s.isManual) return;
    const inP = s.date >= start && s.date <= end;
    if (isGuestKey(s.key)) { if (inP) { guestSessions += 1; guestSpent += s.grand; } return; }
    const c = m[s.key] || (m[s.key] = { key: s.key, names: {}, lifeDates: new Set<string>(), lifeSpent: 0, first: s.date, last: s.date, pDates: new Set<string>(), pSessions: 0, pHours: 0, pSpent: 0, pFnb: 0, sys: {} });
    c.names[s.customer] = (c.names[s.customer] || 0) + 1;
    c.lifeDates.add(s.date); c.lifeSpent += s.grand;
    if (s.date < c.first) c.first = s.date; if (s.date > c.last) c.last = s.date;
    if (inP) { c.pDates.add(s.date); c.pSessions += 1; c.pHours += s.duration; c.pSpent += s.grand; c.pFnb += s.fnb; c.sys[s.system] = (c.sys[s.system] || 0) + 1; }
  });
  const nameOf = (c: C): string => Object.keys(c.names).sort((a, b) => c.names[b] - c.names[a])[0];
  const rows = Object.keys(m).map((k: string) => m[k]).filter((c: C) => c.pSessions > 0).map((c: C) => {
    const fav = Object.keys(c.sys).sort((a, b) => c.sys[b] - c.sys[a])[0] || '-';
    const visits = c.pDates.size;
    return { name: nameOf(c), key: c.key, visits, sessions: c.pSessions, hours: c.pHours, spent: c.pSpent, avg: visits > 0 ? c.pSpent / visits : 0,
      fnb: c.pFnb, fav, last: c.last, daysAgo: daysBetween(c.last, today), due: dueMap[c.key] || 0, isNew: c.first >= start && c.first <= end };
  });
  const slipping = Object.keys(m).map((k: string) => m[k]).filter((c: C) => c.lifeDates.size >= 3 && daysBetween(c.last, today) > 30)
    .sort((a: C, b: C) => b.lifeSpent - a.lifeSpent).slice(0, 8)
    .map((c: C) => ({ name: nameOf(c), visits: c.lifeDates.size, spent: c.lifeSpent, last: c.last, daysAgo: daysBetween(c.last, today) }));
  const newRows = rows.filter((r: any) => r.isNew); const oldRows = rows.filter((r: any) => !r.isNew);
  return {
    rows, slipping, guestSessions, guestSpent,
    newCount: newRows.length, newSpent: newRows.reduce((a: number, r: any) => a + r.spent, 0),
    retCount: oldRows.length, retSpent: oldRows.reduce((a: number, r: any) => a + r.spent, 0),
  };
}

function khataAgeing(balances: any[], all: Sess[], today: string) {
  const byKey: Record<string, Sess[]> = {};
  all.forEach((s: Sess) => { if (!s.isManual && s.known && s.unpaid > 0) (byKey[s.key] = byKey[s.key] || []).push(s); });
  const buckets = { d0_7: 0, d8_30: 0, d31: 0 };
  const rows: { name: string; due: number; oldestDays: number; earlier: number }[] = [];
  let total = 0;
  balances.forEach((b: any) => {
    const due = num(b.due_amount); if (due <= 0) return;
    const name = String(b.customer_name || '').trim();
    total += due;
    const list = (byKey[normName(name)] || []).slice().sort((a: Sess, c: Sess) => (a.date < c.date ? 1 : a.date > c.date ? -1 : num(c.id) - num(a.id)));
    let remaining = due; let oldestDays = 0;
    for (const s of list) {
      if (remaining <= 0) break;
      const part = Math.min(s.unpaid, remaining); remaining -= part;
      const age = daysBetween(s.date, today); if (age > oldestDays) oldestDays = age;
      if (age <= 7) buckets.d0_7 += part; else if (age <= 30) buckets.d8_30 += part; else buckets.d31 += part;
    }
    if (remaining > 0) buckets.d31 += remaining;
    rows.push({ name, due, oldestDays: remaining > 0 ? 999 : oldestDays, earlier: remaining });
  });
  rows.sort((a, b) => b.due - a.due);
  return { total, count: rows.length, buckets, rows };
}

// The WhatsApp "Today's income" report. Same arithmetic and wording as the floor's Close Day.
function buildReport(date: string, salesRaw: any[], cafeRaw: any[]): string {
  let eodCash = 0; let eodUPI = 0; let pcRev = 0; let ps5Rev = 0; let simRev = 0; let fnbRev = 0; let fnbProfit = 0; let miscRev = 0; let khataRev = 0;
  const legacy = date < LEGACY_CUTOFF;
  salesRaw.forEach((s: any) => {
    if (String(s.status || '').trim() !== 'Completed') return;
    if (dayOf(s) !== date) return;
    const rawTotal = num(s.total); const fnb = num(s.fnb_total);
    const gameCost = legacy ? Math.max(0, rawTotal - fnb) : rawTotal;
    const grandTotal = legacy ? rawTotal : rawTotal + fnb;
    const sys = String(s.system || '');
    if (sys.includes('PC')) pcRev += gameCost; else if (sys.includes('PS')) ps5Rev += gameCost; else if (sys.includes('SIM')) simRev += gameCost;
    let m = String(s.method || '').trim();
    if (m.startsWith('Member[')) { const i = m.indexOf('] | '); m = i !== -1 ? m.substring(i + 4).trim() : 'Cash'; }
    if (m.startsWith('Split|')) { const p = m.split('|'); eodCash += Number(p[1] || 0); eodUPI += Number(p[2] || 0); }
    else if (m === 'Cash') eodCash += grandTotal; else if (m === 'UPI') eodUPI += grandTotal;
  });
  cafeRaw.forEach((c: any) => {
    if (dayOf(c) !== date) return;
    const itemsStr = String(c.items || ''); const rev = Number(c.total_revenue || 0);
    if (itemsStr.includes('[Retail]')) { miscRev += rev; if (itemsStr.includes('Khata Paid')) khataRev += rev; }
    else if (c.category !== 'Retail' && c.category !== 'Merch') {
      fnbRev += rev;
      const p = Number(c.profit);
      fnbProfit += isNaN(p) ? rev - Number(c.total_cost || 0) : p;
    }
    const m = String(c.method || c.payment_method || '').trim();
    if (m !== 'Tab' && m !== 'tab') {
      if (m.startsWith('Split|')) { const p = m.split('|'); eodCash += Number(p[1] || 0); eodUPI += Number(p[2] || 0); }
      else if (m === 'Cash') eodCash += rev; else if (m === 'UPI') eodUPI += rev;
    }
  });
  const cleanFnbProfit = Math.round(fnbProfit);
  const finalTotal = eodCash + eodUPI - fnbRev + cleanFnbProfit;
  const [y, mo, dd] = date.split('-').map(Number);
  const suffix = (dd % 10 === 1 && dd !== 11) ? 'st' : (dd % 10 === 2 && dd !== 12) ? 'nd' : (dd % 10 === 3 && dd !== 13) ? 'rd' : 'th';
  const pretty = `${dd}${suffix} ${new Date(y, mo - 1, dd).toLocaleString('en-US', { month: 'long' })}`;
  const f = (n: number) => Math.round(n || 0).toLocaleString('en-IN');
  let t = `Today's income - ${pretty}\n\n`;
  t += `a. Cash - ${f(eodCash)}\n`;
  t += `b. UPI -  ${f(eodUPI)}\n`;
  t += `c. F&B sale - ${f(fnbRev)}\n`;
  t += `d. F&B profit- ${f(cleanFnbProfit)}\n`;
  const miscOnly = miscRev - khataRev;
  if (miscOnly > 0) t += `e. Retail/Misc - ${f(miscOnly)}\n`;
  if (khataRev > 0) t += `${miscOnly > 0 ? 'f' : 'e'}. Old dues collected - ${f(khataRev)}\n`;
  t += `\n${miscRev > 0 ? 'A+B-C+D(Misc)' : 'A+B-C+D'} = Total Net - ${f(finalTotal)}\n\n`;
  t += `Breakup:\n`;
  t += `PS5- ${f(ps5Rev)}\n`;
  t += `PC- ${f(pcRev)}\n`;
  t += `SIM- ${f(simRev)}`;
  return t;
}

async function fetchAllRows(table: string): Promise<{ rows: any[]; failed: boolean }> {
  const rows: any[] = []; const seen = new Set<string>(); let start = 0; const step = 1000; let failed = false;
  for (let guard = 0; guard < 200; guard++) {
    let res: any = await supabase.from(table).select('*').order('id', { ascending: true }).range(start, start + step - 1);
    if (res.error) res = await supabase.from(table).select('*').range(start, start + step - 1);   // table has no "id": fall back
    if (res.error || !res.data) { failed = true; break; }
    const data: any[] = res.data;
    data.forEach((r: any) => { const k = r.id !== undefined && r.id !== null ? String(r.id) : JSON.stringify(r); if (!seen.has(k)) { seen.add(k); rows.push(r); } });
    if (data.length < step) break;
    start += step;
  }
  return { rows, failed };
}

// ---------------------------------------------------------------------
//  SMALL SCREEN PIECES
// ---------------------------------------------------------------------
const CARD = 'bg-[#121824] border border-[#1E293B] rounded-3xl p-4 sm:p-6';

function Delta({ cur, prev, show }: { cur: number; prev: number; show: boolean }) {
  if (!show) return null;
  if (prev === 0) return <span className="text-[10px] text-gray-500 font-bold">{cur === 0 ? 'same as before' : 'previous: ₹0'}</span>;
  const pct = ((cur - prev) / Math.abs(prev)) * 100;
  const up = pct >= 0;
  return (
    <span className={`text-[11px] font-black inline-flex items-center gap-0.5 ${up ? 'text-emerald-400' : 'text-red-400'}`}>
      {up ? <TrendingUp size={12} /> : <TrendingDown size={12} />}{Math.abs(pct).toFixed(1)}%
    </span>
  );
}

function Stat({ title, value, sub, delta, k, tone }: { title: string; value: string; sub?: string; delta?: any; k: string; tone?: string }) {
  return (
    <div className={`${CARD} flex flex-col gap-1.5 min-w-0`}>
      <h3 className="text-[10px] font-black text-gray-500 uppercase tracking-widest">{title}</h3>
      <div className="flex items-end justify-between gap-2 flex-wrap">
        <span data-k={k} className={`text-2xl sm:text-3xl font-black tracking-tight ${tone || 'text-white'}`}>{value}</span>
        {delta}
      </div>
      {sub && <p className="text-[11px] text-gray-500 font-bold leading-snug">{sub}</p>}
    </div>
  );
}

function TrendChart({ pts }: { pts: { label: string; value: number; avg?: number }[] }) {
  const W = 800; const H = 230; const padL = 52; const padR = 12; const padT = 14; const padB = 26;
  if (pts.length === 0) return <p className="text-sm text-gray-500 font-bold py-10 text-center">No data in this period.</p>;
  const max = Math.max(1, ...pts.map((p) => p.value));
  const x = (i: number) => padL + (pts.length <= 1 ? (W - padL - padR) / 2 : (i * (W - padL - padR)) / (pts.length - 1));
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / max);
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(pts.length - 1).toFixed(1)},${H - padB} L${x(0).toFixed(1)},${H - padB} Z`;
  const avgPts = pts.map((p, i) => (p.avg === undefined ? null : `${x(i).toFixed(1)},${y(p.avg).toFixed(1)}`)).filter((v) => v !== null) as string[];
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const labelIdx = Array.from(new Set([0, Math.floor((pts.length - 1) / 2), pts.length - 1]));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Sales trend">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={padL} x2={W - padR} y1={y(max * t)} y2={y(max * t)} stroke="#1E293B" strokeWidth="1" />
          <text x={padL - 6} y={y(max * t) + 4} textAnchor="end" fontSize="11" fill="#6B7280">{inr(max * t)}</text>
        </g>
      ))}
      <path d={area} fill="rgba(249,115,22,0.12)" />
      <path d={line} fill="none" stroke="#F97316" strokeWidth="2.2" strokeLinejoin="round" />
      {avgPts.length > 1 && <polyline points={avgPts.join(' ')} fill="none" stroke="#00D0FF" strokeWidth="1.8" strokeDasharray="5 4" />}
      {pts.map((p, i) => (
        <circle key={i} cx={x(i)} cy={y(p.value)} r={pts.length > 60 ? 3 : 4.5} fill="#F97316" fillOpacity="0.01" stroke="none">
          <title>{`${p.label}: ₹${inr(p.value)}`}</title>
        </circle>
      ))}
      {labelIdx.map((i) => (
        <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle'} fontSize="11" fill="#9CA3AF">{pts[i].label}</text>
      ))}
    </svg>
  );
}

function Pill({ active, onClick, children }: { active: boolean; onClick: () => void; children: any }) {
  return (
    <button onClick={onClick} className={`px-3 py-1.5 rounded-lg text-[11px] font-black border transition-all ${active ? 'bg-orange-500 text-black border-orange-500' : 'bg-[#0B0E14] text-gray-400 border-[#2D3748] hover:text-white'}`}>{children}</button>
  );
}

// ---------------------------------------------------------------------
//  THE PAGE
// ---------------------------------------------------------------------
export default function MasterVault() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [password, setPassword] = useState('');

  const [salesData, setSalesData] = useState<any[]>([]);
  const [cafeData, setCafeData] = useState<any[]>([]);
  const [inventoryData, setInventoryData] = useState<any[]>([]);
  const [balancesData, setBalancesData] = useState<any[]>([]);
  const [badData, setBadData] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState<string[]>([]);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const [timeFilter, setTimeFilter] = useState('This Month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [compare, setCompare] = useState(true);
  const [fnbMetric, setFnbMetric] = useState<'qty' | 'rev' | 'profit'>('qty');
  const [heatMetric, setHeatMetric] = useState<'sessions' | 'sales'>('sessions');
  const [custSort, setCustSort] = useState<'spent' | 'hours' | 'visits'>('spent');
  const [showAllDays, setShowAllDays] = useState(false);
  const [oldestFirst, setOldestFirst] = useState(false);
  const [reportDate, setReportDate] = useState('');
  const [reportText, setReportText] = useState<string | null>(null);

  const fetchAllData = async () => {
    setIsLoading(true);
    const [s, c, i, b, bd] = await Promise.all([fetchAllRows('sales'), fetchAllRows('cafe_orders'), fetchAllRows('inventory'), fetchAllRows('customer_balances'), fetchAllRows('bad_debts')]);
    setSalesData(s.rows); setCafeData(c.rows); setInventoryData(i.rows); setBalancesData(b.rows); setBadData(bd.failed ? [] : bd.rows);
    const failed: string[] = [];
    if (s.failed) failed.push('Sessions'); if (c.failed) failed.push('Counter / misc sales'); if (i.failed) failed.push('Inventory'); if (b.failed) failed.push('Khata balances');
    setLoadFailed(failed); setLastUpdated(new Date()); setIsLoading(false);
  };
  useEffect(() => { if (isAuthenticated) fetchAllData(); }, [isAuthenticated]);

  const today = useMemo(() => IST_FMT.format(new Date()), [lastUpdated]);
  useEffect(() => { if (!reportDate) setReportDate(today); }, [today]);

  const engine = useMemo(() => buildEngine(salesData, cafeData), [salesData, cafeData]);
  const firstDate = useMemo(() => { const k = Object.keys(engine.days).sort(); return k.length ? k[0] : today; }, [engine, today]);
  const range = useMemo(() => getRange(timeFilter, today, customStart, customEnd, firstDate), [timeFilter, today, customStart, customEnd, firstDate]);
  const endClamped = range.end > today ? today : range.end;

  const cur = useMemo(() => sumDays(engine.days, range.start, range.end), [engine, range]);
  const prev = useMemo(() => (compare && range.prev ? sumDays(engine.days, range.prev.start, range.prev.end) : null), [engine, range, compare]);
  const showCmp = prev !== null;
  const p0: Day = prev || emptyDay('');

  const sessIn = useMemo(() => engine.sessions.filter((s: Sess) => s.date >= range.start && s.date <= range.end), [engine, range]);
  const cafeIn = useMemo(() => engine.cafe.filter((c: CafeRow) => c.date >= range.start && c.date <= range.end), [engine, range]);
  const sessAgg = (list: Sess[]) => { let grand = 0; let n = 0; list.forEach((s: Sess) => { if (!s.isManual) { grand += s.grand; n += 1; } }); return { grand, n }; };
  const curAgg = sessAgg(sessIn);
  const prevAgg = useMemo(() => (range.prev && compare ? sessAgg(engine.sessions.filter((s: Sess) => s.date >= range.prev!.start && s.date <= range.prev!.end)) : { grand: 0, n: 0 }), [engine, range, compare]);
  const avgBill = curAgg.n > 0 ? curAgg.grand / curAgg.n : 0;
  const prevAvgBill = prevAgg.n > 0 ? prevAgg.grand / prevAgg.n : 0;

  const received = cur.cash + cur.upi + cur.otherPay;
  const prevReceived = p0.cash + p0.upi + p0.otherPay;
  const expectedReceived = cur.sales - cur.unpaid + cur.dues;
  const checkDiff = cur.check;
  const checkOk = Math.abs(checkDiff) < 0.5;

  const trend = useMemo(() => trendPoints(engine.days, range.start, endClamped), [engine, range]);
  const isDaily = trend.length > 0 && trend[0].avg !== undefined;
  const trendOpen = trend.filter((p: any) => p.value > 0);
  const bestDay = trendOpen.length ? trendOpen.reduce((a: any, b: any) => (b.value > a.value ? b : a)) : null;
  const slowDay = trendOpen.length > 1 ? trendOpen.reduce((a: any, b: any) => (b.value < a.value ? b : a)) : null;

  const calDays = Math.max(1, daysBetween(range.start, endClamped) + 1);
  const heat = useMemo(() => heatmap(sessIn), [sessIn]);
  const heatGrid = heatMetric === 'sessions' ? heat.sessions : heat.sales;
  let heatMax = 0; let busiest = { d: 0, h: 0, v: 0 };
  for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) { const v = heatGrid[d][h]; if (v > heatMax) heatMax = v; if (heat.sessions[d][h] > busiest.v) busiest = { d, h, v: heat.sessions[d][h] }; }
  const sysRows = useMemo(() => systemTable(sessIn, calDays), [sessIn, calDays]);
  const wdAvg = useMemo(() => weekdayAverages(engine.days, range.start, range.end, today), [engine, range, today]);
  const wdMax = Math.max(1, ...wdAvg.map((w) => w.avg || 0));

  const fnb = useMemo(() => fnbRanking(cafeIn, inventoryData), [cafeIn, inventoryData]);
  const fnbTop = useMemo(() => fnb.sold.slice().sort((a, b) => (b[fnbMetric] - a[fnbMetric]) || (b.qty - a.qty)).slice(0, 10), [fnb, fnbMetric]);
  const fnbSlow = fnb.slow.slice(0, 10);

  const cust = useMemo(() => customerStats(engine.sessions, range.start, range.end, balancesData, today), [engine, range, balancesData, today]);
  const custRows = useMemo(() => {
    const key = custSort === 'spent' ? 'spent' : custSort === 'hours' ? 'hours' : 'visits';
    return cust.rows.slice().sort((a: any, b: any) => (b[key] - a[key]) || (b.spent - a.spent)).slice(0, 20);
  }, [cust, custSort]);

  const khata = useMemo(() => khataAgeing(balancesData, engine.sessions, today), [balancesData, engine, today]);

  const memRows = useMemo(() => {
    const types = ['PS5', 'PC', 'Racing Sim'];
    return types.map((t: string) => {
      const sold = cafeIn.filter((c: CafeRow) => c.kind === 'membership' && c.memType === t);
      const redeemed = sessIn.filter((s: Sess) => s.member && !s.isManual && s.sysType === t).reduce((a: number, s: Sess) => a + s.duration, 0);
      const remaining = inventoryData.filter((i: any) => { const c = String(i.category || '').toLowerCase(); return c.startsWith('membership') && c.includes(t.toLowerCase()); }).reduce((a: number, i: any) => a + num(i.stock_level), 0);
      return { type: t, count: sold.length, revenue: sold.reduce((a: number, c: CafeRow) => a + c.rev, 0), redeemed, remaining };
    });
  }, [cafeIn, sessIn, inventoryData]);

  const dayRows = useMemo(() => {
    const rows = Object.keys(engine.days).filter((k: string) => k >= range.start && k <= range.end).map((k: string) => engine.days[k])
      .filter((d: Day) => d.sales !== 0 || d.cash + d.upi + d.otherPay !== 0 || d.dues !== 0);
    rows.sort((a: Day, b: Day) => (oldestFirst ? (a.date < b.date ? -1 : 1) : (a.date < b.date ? 1 : -1)));
    return rows;
  }, [engine, range, oldestFirst]);
  const dayRowsShown = showAllDays ? dayRows : dayRows.slice(0, 31);

  const attention = useMemo(() => {
    const inR = (x: any) => !x.date || (x.date >= range.start && x.date <= range.end);
    return {
      unknown: engine.health.unknownMethod.filter(inR), over: engine.health.overReceived.filter(inR),
      noDate: engine.health.noDate, odd: Object.keys(engine.health.oddStatus),
    };
  }, [engine, range]);
  const attentionCount = attention.unknown.length + attention.over.length + attention.noDate.length + attention.odd.length;

  const downloadCsv = () => {
    const head = ['Date', 'Total Sales', 'Gaming', 'F&B', 'Memberships', 'Other income', 'Cash', 'UPI', 'Card/Bank', 'Unpaid (Khata)', 'Dues collected', 'F&B profit', 'Hours', 'Sessions', 'Check'];
    const lines = dayRows.slice().sort((a: Day, b: Day) => (a.date < b.date ? -1 : 1)).map((d: Day) => [d.date, d.sales, d.gaming, d.fnb, d.memberships, d.other, d.cash, d.upi, d.otherPay, d.unpaid, d.dues, d.fnbProfit, d.hours, d.sessions, d.check].join(','));
    const blob = new Blob([[head.join(',')].concat(lines).join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a');
    a.href = url; a.download = `gamerarena-daily-${range.start}_to_${range.end}.csv`; a.click(); URL.revokeObjectURL(url);
  };

  const handleLogin = async (e: any) => {
    e.preventDefault();
    try {
      const msgBuffer = new TextEncoder().encode(password);
      const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      const hashHex = hashArray.map((b: number) => b.toString(16).padStart(2, '0')).join('');
      if (hashHex === '5649e4c3a5806740cc07eb9b5ef38e547122ef70ad2014b64ddc8ebd2539c4b0') {
        setIsAuthenticated(true);
      } else {
        alert('Incorrect Password');
      }
    } catch (err) {
      console.error('Auth Error');
    }
  };

  if (!isAuthenticated) {
    return (
      <div className="flex h-screen w-screen bg-[#05070A] text-white items-center justify-center p-4">
        <form onSubmit={handleLogin} className="bg-[#121824] p-6 sm:p-8 rounded-3xl border border-[#1E293B] shadow-2xl w-full max-w-sm text-center">
          <div className="flex justify-center mb-6"><Lock size={40} className="text-orange-500" /></div>
          <h2 className="text-xl sm:text-2xl font-black mb-6">Master Vault Access</h2>
          <input type="password" placeholder="Enter Vault PIN" className="w-full bg-[#0B0E14] p-4 text-center rounded-xl border border-[#2D3748] focus:border-orange-500 outline-none font-bold tracking-widest mb-4" value={password} onChange={(e: any) => setPassword(e.target.value)} />
          <button type="submit" className="w-full bg-orange-500 text-black py-4 rounded-xl font-black hover:bg-white transition-all">Unlock Vault</button>
        </form>
      </div>
    );
  }

  const th = 'px-3 py-2 text-[10px] font-black text-gray-500 uppercase tracking-widest whitespace-nowrap';
  const td = 'px-3 py-2.5 text-xs sm:text-sm font-bold whitespace-nowrap';
  const periodLabel = timeFilter === 'Custom Dates' ? `${fmtDay(range.start)} to ${fmtDay(range.end)}` : timeFilter;

  return (
    <div className="flex flex-col md:flex-row h-screen w-screen bg-[#05070A] text-white font-sans overflow-hidden">

      {/* DESKTOP SIDEBAR */}
      <div className="hidden md:flex w-16 bg-[#0B0E14] border-r border-[#1E293B] flex-col items-center py-4 shrink-0 z-10 gap-4">
        <a href="/" className="p-3 bg-[#1A2235] text-gray-400 hover:text-[#00D0FF] hover:border-[#00D0FF] border border-[#2D3748] rounded-xl transition-all shadow-sm" title="Live Floor"><Monitor size={20} /></a>
        <a href="/vault/inventory" className="p-3 bg-[#1A2235] text-gray-400 hover:text-[#00D0FF] hover:border-[#00D0FF] border border-[#2D3748] rounded-xl transition-all shadow-sm" title="Inventory"><Package size={20} /></a>
        <div className="p-3 bg-orange-500/20 text-orange-500 border border-orange-500 rounded-xl transition-all shadow-[0_0_15px_rgba(249,115,22,0.2)]" title="Master Vault"><BarChart3 size={20} /></div>
        <a href="/vault/ledger" className="p-3 bg-[#1A2235] text-gray-400 hover:text-emerald-500 hover:border-emerald-500 border border-[#2D3748] rounded-xl transition-all shadow-sm" title="Finance"><Building2 size={20} /></a>
      </div>

      {/* MOBILE NAV */}
      <div className="md:hidden fixed bottom-0 left-0 right-0 h-16 bg-[#0B0E14] border-t border-[#1E293B] flex items-center justify-around z-40 px-2 shadow-2xl">
        <a href="/" className="p-2.5 bg-[#1A2235] text-gray-400 hover:text-[#00D0FF] rounded-xl border border-[#2D3748]" title="Live Floor"><Monitor size={20} /></a>
        <a href="/vault/inventory" className="p-2.5 bg-[#1A2235] text-gray-400 hover:text-[#00D0FF] rounded-xl border border-[#2D3748]" title="Inventory"><Package size={20} /></a>
        <div className="p-2.5 bg-orange-500/20 text-orange-500 border border-orange-500 rounded-xl transition-all" title="Master Vault"><BarChart3 size={20} /></div>
        <a href="/vault/ledger" className="p-2.5 bg-[#1A2235] text-gray-400 hover:text-emerald-500 rounded-xl border border-[#2D3748]" title="Finance"><Building2 size={20} /></a>
      </div>

      <div className="flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-8 pb-24 md:pb-8">
        <div className="max-w-7xl mx-auto flex flex-col gap-4 sm:gap-6">

          {/* HEADER */}
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight flex items-center gap-2">
                Master <span className="text-orange-500">Analytics</span>
                {isLoading && <span className="text-[10px] text-orange-500 bg-orange-500/10 px-2 py-1 rounded border border-orange-500/20 ml-2 animate-pulse">Syncing...</span>}
              </h1>
              <p className="text-[11px] text-gray-500 font-bold mt-1">{periodLabel}: {fmtDay(range.start)}{range.start !== range.end ? ` to ${fmtDay(range.end)}` : ''}{lastUpdated ? ` · updated ${lastUpdated.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : ''}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:gap-3 w-full md:w-auto">
              {timeFilter === 'Custom Dates' && (
                <div className="flex items-center gap-2 bg-[#121824] p-1.5 rounded-xl border border-orange-500/50 w-full sm:w-auto">
                  <input type="date" className="bg-[#0B0E14] text-xs font-bold text-gray-300 p-1.5 rounded-lg border border-[#2D3748] outline-none flex-1 [color-scheme:dark]" value={customStart} onChange={(e: any) => setCustomStart(e.target.value)} />
                  <span className="text-xs text-gray-500 font-bold uppercase px-1">To</span>
                  <input type="date" className="bg-[#0B0E14] text-xs font-bold text-gray-300 p-1.5 rounded-lg border border-[#2D3748] outline-none flex-1 [color-scheme:dark]" value={customEnd} onChange={(e: any) => setCustomEnd(e.target.value)} />
                </div>
              )}
              <div className="flex items-center gap-3 bg-[#121824] p-1.5 rounded-xl border border-[#1E293B] w-full sm:w-auto">
                <Calendar size={16} className="text-gray-400 ml-2" />
                <select data-k="period" className="bg-transparent text-sm font-bold text-white outline-none cursor-pointer pr-2 w-full" value={timeFilter} onChange={(e: any) => setTimeFilter(e.target.value)}>
                  {['Today', 'Yesterday', 'This Week', 'Last Week', 'This Month', 'Last Month', 'Lifetime', 'Custom Dates'].map((t: string) => <option key={t} value={t} className="bg-[#121824]">{t}</option>)}
                </select>
              </div>
              <label className="flex items-center gap-2 text-[11px] font-black text-gray-400 bg-[#121824] px-3 py-2.5 rounded-xl border border-[#1E293B] cursor-pointer select-none">
                <input type="checkbox" checked={compare} onChange={(e: any) => setCompare(e.target.checked)} className="accent-orange-500" /> Compare
              </label>
              <button onClick={fetchAllData} className="text-[11px] font-black text-gray-300 bg-[#121824] px-3 py-2.5 rounded-xl border border-[#1E293B] hover:text-white hover:border-orange-500 transition-all">Refresh</button>
            </div>
          </div>

          {loadFailed.length > 0 && (
            <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-xs font-bold p-4 rounded-2xl flex gap-2 items-start">
              <AlertCircle size={16} className="shrink-0 mt-0.5" />
              <span>Could not load: {loadFailed.join(', ')}. The numbers below may be incomplete. Please press Refresh. If this keeps happening, check your internet and Supabase.</span>
            </div>
          )}

          {/* SCORECARDS */}
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3 sm:gap-4">
            <Stat k="sales" title="Total Sales" value={`₹${inr(cur.sales)}`} delta={<Delta cur={cur.sales} prev={p0.sales} show={showCmp} />}
              sub={`Gaming ₹${inr(cur.gaming)} · F&B ₹${inr(cur.fnb)} · Memberships ₹${inr(cur.memberships)} · Other ₹${inr(cur.other)}`} />
            <Stat k="received" title="Money Received" tone="text-emerald-400" value={`₹${inr(received)}`} delta={<Delta cur={received} prev={prevReceived} show={showCmp} />}
              sub={`Cash ₹${inr(cur.cash)} · UPI ₹${inr(cur.upi)}${cur.otherPay > 0 ? ` · Card/Bank ₹${inr(cur.otherPay)}` : ''}`} />
            <Stat k="khata" title="Khata Pending (Now)" tone={khata.total > 0 ? 'text-orange-400' : 'text-white'} value={`₹${inr(khata.total)}`}
              sub={khata.count > 0 ? `${khata.count} customer${khata.count > 1 ? 's' : ''} owe you money` : 'Nobody owes you anything'} />
            <Stat k="hours" title="Hours Played" value={inr(cur.hours)} delta={<Delta cur={cur.hours} prev={p0.hours} show={showCmp} />} sub={`${curAgg.n} sessions`} />
            <Stat k="avgbill" title="Average Bill" value={`₹${inr(avgBill)}`} delta={<Delta cur={avgBill} prev={prevAvgBill} show={showCmp} />} sub="per session (gaming + its F&B)" />
            <Stat k="fnbprofit" title="F&B Profit" tone="text-[#00D0FF]" value={`₹${inr(cur.fnbProfit)}`} delta={<Delta cur={cur.fnbProfit} prev={p0.fnbProfit} show={showCmp} />} sub={`on F&B sales of ₹${inr(cur.fnb)}`} />
          </div>

          {/* MONEY CHECK + ATTENTION */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
            <div className={`${CARD} ${checkOk ? 'border-emerald-500/30' : 'border-red-500/50'}`}>
              <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest mb-4 flex items-center gap-2"><CheckCircle2 size={14} /> Money Check · {periodLabel}</h3>
              <div className="text-sm font-bold space-y-2">
                <div className="flex justify-between"><span className="text-gray-400">Total Sales</span><span data-k="chk-sales">₹{inr(cur.sales)}</span></div>
                <div className="flex justify-between"><span className="text-gray-400">− Not paid yet (Khata created)</span><span data-k="chk-unpaid" className="text-orange-400">₹{inr(cur.unpaid)}</span></div>
                <div className="flex justify-between"><span className="text-gray-400">+ Old dues collected</span><span data-k="chk-dues" className="text-emerald-400">₹{inr(cur.dues)}</span></div>
                <div className="flex justify-between border-t border-[#1E293B] pt-2"><span className="text-gray-300">= Money we should have received</span><span data-k="chk-expected">₹{inr(expectedReceived)}</span></div>
                <div className="flex justify-between"><span className="text-gray-300">Money actually received</span><span data-k="chk-actual">₹{inr(received)}</span></div>
              </div>
              <div data-k="chk-status" className={`mt-4 p-3 rounded-xl text-xs font-black flex items-center gap-2 ${checkOk ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30' : 'bg-red-500/10 text-red-300 border border-red-500/40'}`}>
                {checkOk ? <><CheckCircle2 size={16} /> Everything matches. Your numbers are consistent.</> : <><AlertCircle size={16} /> Does not match by ₹{inr(Math.abs(checkDiff))}. See "Needs attention" to find the rows.</>}
              </div>
            </div>

            <div className={CARD}>
              <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest mb-4 flex items-center gap-2"><AlertCircle size={14} /> Needs Attention <span data-k="attn-count" className={`px-2 py-0.5 rounded text-[10px] ${attentionCount ? 'bg-red-500/20 text-red-300' : 'bg-emerald-500/20 text-emerald-300'}`}>{attentionCount}</span></h3>
              {attentionCount === 0 ? (
                <p className="text-sm text-gray-500 font-bold">No problems found in your records for this period.</p>
              ) : (
                <div className="space-y-3 text-xs font-bold max-h-56 overflow-y-auto custom-scrollbar pr-1">
                  {attention.unknown.length > 0 && <div><p className="text-red-300 mb-1">Payment method not recognised ({attention.unknown.length}) — these are missing from "Money received":</p>
                    {attention.unknown.slice(0, 8).map((r: any, i: number) => <p key={i} className="text-gray-400">{fmtDay(r.date)} · {r.kind} · {r.who} · ₹{inr(r.amount)} · "{r.method}"</p>)}</div>}
                  {attention.over.length > 0 && <div><p className="text-red-300 mb-1">Received amount differs from the bill ({attention.over.length}):</p>
                    {attention.over.slice(0, 8).map((r: any, i: number) => <p key={i} className="text-gray-400">{fmtDay(r.date)} · {r.kind} · {r.who} · {r.amount > 0 ? 'extra' : 'short'} ₹{inr(Math.abs(r.amount))}</p>)}</div>}
                  {attention.noDate.length > 0 && <div><p className="text-red-300 mb-1">Records without a valid date, left out ({attention.noDate.length}):</p>
                    {attention.noDate.slice(0, 5).map((r: any, i: number) => <p key={i} className="text-gray-400">{r.kind} · {r.who} · ₹{inr(r.amount)}</p>)}</div>}
                  {attention.odd.length > 0 && <div><p className="text-red-300 mb-1">Sessions with an unusual status, left out:</p>
                    {attention.odd.map((k: string) => <p key={k} className="text-gray-400">"{k}" × {engine.health.oddStatus[k]}</p>)}</div>}
                </div>
              )}
            </div>
          </div>

          {/* TREND */}
          <div className={CARD}>
            <div className="flex flex-wrap justify-between items-start gap-2 mb-3">
              <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest flex items-center gap-2"><TrendingUp size={14} /> Sales Trend {isDaily ? '(daily)' : '(weekly)'}</h3>
              <div className="flex items-center gap-3 text-[10px] font-black text-gray-500">
                <span className="flex items-center gap-1"><span className="w-3 h-0.5 bg-orange-500 inline-block" /> Sales</span>
                {isDaily && <span className="flex items-center gap-1"><span className="w-3 h-0.5 bg-[#00D0FF] inline-block" /> 7-day average</span>}
              </div>
            </div>
            <TrendChart pts={trend} />
            {bestDay && (
              <div className="flex flex-wrap gap-4 mt-3 text-xs font-bold">
                <span className="text-gray-400">Best {isDaily ? 'day' : 'week'}: <span data-k="best-day" className="text-emerald-400">{bestDay.label} · ₹{inr(bestDay.value)}</span></span>
                {slowDay && <span className="text-gray-400">Slowest {isDaily ? 'open day' : 'week'}: <span className="text-orange-400">{slowDay.label} · ₹{inr(slowDay.value)}</span></span>}
              </div>
            )}
          </div>

          {/* WHAT SELLS */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
            <div className={CARD}>
              <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
                <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest">Top 10 F&B Items</h3>
                <div className="flex gap-1.5"><Pill active={fnbMetric === 'qty'} onClick={() => setFnbMetric('qty')}>Quantity</Pill><Pill active={fnbMetric === 'rev'} onClick={() => setFnbMetric('rev')}>Revenue</Pill><Pill active={fnbMetric === 'profit'} onClick={() => setFnbMetric('profit')}>Profit</Pill></div>
              </div>
              {fnbTop.length === 0 ? <p className="text-sm text-gray-500 font-bold py-6 text-center">No F&B sold in this period.</p> : (
                <div className="overflow-x-auto"><table className="w-full text-left" data-k="fnb-top"><thead><tr><th className={th}>#</th><th className={th}>Item</th><th className={`${th} text-right`}>Qty</th><th className={`${th} text-right`}>Revenue*</th><th className={`${th} text-right`}>Profit*</th></tr></thead>
                  <tbody>{fnbTop.map((it, i: number) => (
                    <tr key={it.name} className="border-t border-[#1E293B]"><td className={`${td} text-gray-500`}>{i + 1}</td><td className={`${td} text-white`}>{it.name}</td><td className={`${td} text-right`}>{it.qty}</td>
                      <td className={`${td} text-right text-gray-300`}>{it.known ? `₹${inr(it.rev)}` : '—'}</td><td className={`${td} text-right text-emerald-400`}>{it.known ? `₹${inr(it.profit)}` : '—'}</td></tr>))}</tbody></table></div>
              )}
              <p className="text-[10px] text-gray-600 font-bold mt-2">Read from the figures saved with each sale (price and cost at that time). Single-item sales only. {fnb.bills > 0 ? `${fnb.bills} bill${fnb.bills > 1 ? 's' : ''} with several items (₹${inr(fnb.billRev)} sales, ₹${inr(fnb.billProfit)} profit) are counted in totals, not per item.` : ''}</p>
            </div>

            <div className={CARD}>
              <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest mb-3">Slowest 10 Items (sold least)</h3>
              {fnbSlow.length === 0 ? <p className="text-sm text-gray-500 font-bold py-6 text-center">No items in Inventory.</p> : (
                <div className="overflow-x-auto"><table className="w-full text-left" data-k="fnb-slow"><thead><tr><th className={th}>Item</th><th className={`${th} text-right`}>Sold</th><th className={`${th} text-right`}>In stock</th><th className={`${th} text-right`}>Stock value</th></tr></thead>
                  <tbody>{fnbSlow.map((it) => (
                    <tr key={it.name} className="border-t border-[#1E293B]"><td className={`${td} text-white`}>{it.name}</td><td className={`${td} text-right ${it.qty === 0 ? 'text-red-400' : ''}`}>{it.qty}</td><td className={`${td} text-right`}>{inr(it.stock)}</td><td className={`${td} text-right text-orange-400`}>₹{inr(it.stockValue)}</td></tr>))}</tbody></table></div>
              )}
              <p className="text-[10px] text-gray-600 font-bold mt-2">Stock value = quantity in stock × cost price. Items with 0 sold are money sitting on your shelf.</p>
            </div>
          </div>

          {/* WHEN BUSY + SYSTEMS */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
            <div className={CARD}>
              <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
                <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest flex items-center gap-2"><Clock size={14} /> When You Are Busy</h3>
                <div className="flex gap-1.5"><Pill active={heatMetric === 'sessions'} onClick={() => setHeatMetric('sessions')}>Sessions</Pill><Pill active={heatMetric === 'sales'} onClick={() => setHeatMetric('sales')}>Sales</Pill></div>
              </div>
              {heat.maxH < 0 ? <p className="text-sm text-gray-500 font-bold py-6 text-center">No sessions in this period.</p> : (
                <>
                  <p data-k="busiest" className="text-xs font-bold text-gray-400 mb-3">Busiest slot: <span className="text-orange-400">{WEEKDAYS[busiest.d]} {hourLabel(busiest.h)}</span> ({busiest.v} session{busiest.v === 1 ? '' : 's'} started)</p>
                  <div className="overflow-x-auto">
                    <table className="border-separate" style={{ borderSpacing: 2 }}>
                      <thead><tr><th></th>{Array.from({ length: heat.maxH - heat.minH + 1 }, (_, i) => heat.minH + i).map((h: number) => <th key={h} className="text-[9px] text-gray-500 font-bold px-1">{hourLabel(h)}</th>)}</tr></thead>
                      <tbody>{[1, 2, 3, 4, 5, 6, 0].map((d: number) => (
                        <tr key={d}><td className="text-[10px] text-gray-400 font-black pr-2">{WEEKDAYS[d]}</td>
                          {Array.from({ length: heat.maxH - heat.minH + 1 }, (_, i) => heat.minH + i).map((h: number) => {
                            const v = heatGrid[d][h]; const a = heatMax > 0 ? v / heatMax : 0;
                            return <td key={h} title={`${WEEKDAYS[d]} ${hourLabel(h)}: ${heatMetric === 'sales' ? '₹' + inr(v) : v + ' sessions'}`} className="w-8 h-7 text-center text-[9px] font-black rounded" style={{ backgroundColor: v > 0 ? `rgba(249,115,22,${0.12 + 0.8 * a})` : 'rgba(255,255,255,0.03)', color: a > 0.5 ? '#000' : '#9CA3AF' }}>{v > 0 ? (heatMetric === 'sales' ? Math.round(v / 100) / 10 + 'k' : v) : ''}</td>;
                          })}</tr>))}</tbody>
                    </table>
                  </div>
                  <p className="text-[10px] text-gray-600 font-bold mt-2">Based on check-in time. {heatMetric === 'sales' ? 'Numbers are sales in thousands (k).' : 'Numbers are sessions started.'}</p>
                </>
              )}
            </div>

            <div className={CARD}>
              <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest mb-3 flex items-center gap-2"><Gamepad2 size={14} /> Systems & Weekdays</h3>
              {sysRows.length === 0 ? <p className="text-sm text-gray-500 font-bold py-6 text-center">No sessions in this period.</p> : (
                <div className="overflow-x-auto"><table className="w-full text-left" data-k="sys-table"><thead><tr><th className={th}>System</th><th className={`${th} text-right`}>Sessions</th><th className={`${th} text-right`}>Hours</th><th className={`${th} text-right`}>Gaming ₹</th><th className={`${th} text-right`}>₹ / hour</th><th className={`${th} text-right`}>Hrs / day</th></tr></thead>
                  <tbody>{sysRows.map((r) => (
                    <tr key={r.system} className="border-t border-[#1E293B]"><td className={`${td} text-white`}>{r.system}</td><td className={`${td} text-right`}>{r.sessions}</td><td className={`${td} text-right`}>{inr(r.hours)}</td><td className={`${td} text-right text-emerald-400`}>₹{inr(r.game)}</td><td className={`${td} text-right`}>{r.hours > 0 ? `₹${inr(r.perHour)}` : '—'}</td><td className={`${td} text-right`}>{inr(r.hoursPerDay)}</td></tr>))}</tbody></table></div>
              )}
              <h4 className="text-[10px] font-black text-gray-500 uppercase tracking-widest mt-5 mb-2">Average sales by weekday</h4>
              <div className="space-y-1.5">{wdAvg.map((w) => (
                <div key={w.name} className="flex items-center gap-2 text-xs font-bold"><span className="w-8 text-gray-400">{w.name}</span>
                  <div className="flex-1 h-3 bg-[#0B0E14] rounded overflow-hidden"><div className="h-full bg-orange-500/80" style={{ width: `${w.avg ? (w.avg / wdMax) * 100 : 0}%` }} /></div>
                  <span className="w-20 text-right text-gray-300">{w.avg === null ? '—' : `₹${inr(w.avg)}`}</span></div>))}</div>
            </div>
          </div>

          {/* CUSTOMERS */}
          <div className={CARD}>
            <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
              <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest flex items-center gap-2"><Users size={14} /> Top Customers · {periodLabel}</h3>
              <div className="flex gap-1.5"><Pill active={custSort === 'spent'} onClick={() => setCustSort('spent')}>Spend</Pill><Pill active={custSort === 'hours'} onClick={() => setCustSort('hours')}>Hours</Pill><Pill active={custSort === 'visits'} onClick={() => setCustSort('visits')}>Visits</Pill></div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4 text-xs font-bold">
              <div className="bg-[#0B0E14] border border-[#1E293B] rounded-xl p-3"><p className="text-gray-500 text-[10px] uppercase tracking-widest">New customers</p><p data-k="new-cust" className="text-lg font-black">{cust.newCount} <span className="text-xs text-gray-500">· ₹{inr(cust.newSpent)}</span></p></div>
              <div className="bg-[#0B0E14] border border-[#1E293B] rounded-xl p-3"><p className="text-gray-500 text-[10px] uppercase tracking-widest">Returning</p><p data-k="ret-cust" className="text-lg font-black">{cust.retCount} <span className="text-xs text-gray-500">· ₹{inr(cust.retSpent)}</span></p></div>
              <div className="bg-[#0B0E14] border border-[#1E293B] rounded-xl p-3"><p className="text-gray-500 text-[10px] uppercase tracking-widest">Guest / walk-in</p><p className="text-lg font-black">{cust.guestSessions} <span className="text-xs text-gray-500">· ₹{inr(cust.guestSpent)}</span></p></div>
              <div className="bg-[#0B0E14] border border-[#1E293B] rounded-xl p-3"><p className="text-gray-500 text-[10px] uppercase tracking-widest">Named customers</p><p className="text-lg font-black">{cust.rows.length}</p></div>
            </div>
            {custRows.length === 0 ? <p className="text-sm text-gray-500 font-bold py-6 text-center">No named customers in this period.</p> : (
              <div className="overflow-x-auto"><table className="w-full text-left" data-k="cust-table"><thead><tr><th className={th}>#</th><th className={th}>Customer</th><th className={`${th} text-right`}>Visits</th><th className={`${th} text-right`}>Hours</th><th className={`${th} text-right`}>Spent</th><th className={`${th} text-right`}>Avg / visit</th><th className={`${th} text-right`}>F&B</th><th className={th}>Favourite</th><th className={th}>Last visit</th><th className={`${th} text-right`}>Owes</th></tr></thead>
                <tbody>{custRows.map((r: any, i: number) => (
                  <tr key={r.key} className="border-t border-[#1E293B]"><td className={`${td} text-gray-500`}>{i + 1}</td><td className={`${td} text-white`}>{r.name}{r.isNew && <span className="ml-2 text-[9px] bg-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded font-black">NEW</span>}</td>
                    <td className={`${td} text-right`}>{r.visits}</td><td className={`${td} text-right`}>{inr(r.hours)}</td><td className={`${td} text-right text-emerald-400`}>₹{inr(r.spent)}</td><td className={`${td} text-right`}>₹{inr(r.avg)}</td><td className={`${td} text-right`}>₹{inr(r.fnb)}</td>
                    <td className={`${td} text-gray-300`}>{r.fav}</td><td className={`${td} text-gray-400`}>{fmtDay(r.last)} <span className="text-gray-600">({r.daysAgo}d)</span></td><td className={`${td} text-right ${r.due > 0 ? 'text-orange-400' : 'text-gray-600'}`}>{r.due > 0 ? `₹${inr(r.due)}` : '—'}</td></tr>))}</tbody></table></div>
            )}
            {cust.slipping.length > 0 && (
              <div className="mt-5">
                <h4 className="text-[10px] font-black text-orange-400 uppercase tracking-widest mb-2">Regulars you may be losing (3+ visits, not seen for 30+ days)</h4>
                <div className="flex flex-wrap gap-2">{cust.slipping.map((r: any) => <span key={r.name} className="text-xs font-bold bg-[#0B0E14] border border-[#2D3748] rounded-lg px-3 py-1.5">{r.name} <span className="text-gray-500">· {r.visits} visits · ₹{inr(r.spent)} · {r.daysAgo}d ago</span></span>)}</div>
              </div>
            )}
            <p className="text-[10px] text-gray-600 font-bold mt-3">Customers are matched by name, ignoring capital letters and extra spaces. "Rohan" and "Rohan Patil" are treated as different people.</p>
          </div>

          {/* MEMBERSHIPS + KHATA */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
            <div className={CARD}>
              <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest mb-3">Memberships · {periodLabel}</h3>
              <div className="overflow-x-auto"><table className="w-full text-left" data-k="mem-table"><thead><tr><th className={th}>Type</th><th className={`${th} text-right`}>Sold</th><th className={`${th} text-right`}>Revenue</th><th className={`${th} text-right`}>Hrs used</th><th className={`${th} text-right`}>Hrs left</th></tr></thead>
                <tbody>{memRows.map((r) => (
                  <tr key={r.type} className="border-t border-[#1E293B]"><td className={`${td} text-white`}>{r.type}</td><td className={`${td} text-right`}>{r.count}</td><td className={`${td} text-right text-emerald-400`}>₹{inr(r.revenue)}</td><td className={`${td} text-right`}>{inr(r.redeemed)}</td><td className={`${td} text-right text-orange-400`}>{inr(r.remaining)}</td></tr>))}</tbody></table></div>
              <p className="text-[10px] text-gray-600 font-bold mt-2">Hrs left = hours still owed to members (from Inventory). Memberships count as sales when sold, never when played.</p>
            </div>

            <div className={CARD}>
              <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest mb-3">Khata (Pay Later) · Right Now</h3>
              <div className="grid grid-cols-3 gap-2 mb-4 text-center">
                <div className="bg-[#0B0E14] border border-[#1E293B] rounded-xl p-2.5"><p className="text-[9px] text-gray-500 font-black uppercase">0–7 days</p><p data-k="age-0" className="text-sm font-black">₹{inr(khata.buckets.d0_7)}</p></div>
                <div className="bg-[#0B0E14] border border-[#1E293B] rounded-xl p-2.5"><p className="text-[9px] text-gray-500 font-black uppercase">8–30 days</p><p data-k="age-1" className="text-sm font-black text-orange-300">₹{inr(khata.buckets.d8_30)}</p></div>
                <div className="bg-[#0B0E14] border border-[#1E293B] rounded-xl p-2.5"><p className="text-[9px] text-gray-500 font-black uppercase">31+ days</p><p data-k="age-2" className="text-sm font-black text-red-400">₹{inr(khata.buckets.d31)}</p></div>
              </div>
              {khata.rows.length === 0 ? <p className="text-sm text-gray-500 font-bold py-4 text-center">Nobody owes you anything.</p> : (
                <div className="overflow-x-auto"><table className="w-full text-left" data-k="khata-table"><thead><tr><th className={th}>Customer</th><th className={`${th} text-right`}>Owes</th><th className={`${th} text-right`}>Oldest</th></tr></thead>
                  <tbody>{khata.rows.slice(0, 8).map((r) => (
                    <tr key={r.name} className="border-t border-[#1E293B]"><td className={`${td} text-white`}>{r.name}</td><td className={`${td} text-right text-orange-400`}>₹{inr(r.due)}</td><td className={`${td} text-right text-gray-400`}>{r.oldestDays === 999 ? 'earlier' : `${r.oldestDays} days`}</td></tr>))}</tbody></table></div>
              )}
              <p className="text-[10px] text-gray-600 font-bold mt-2">To receive a payment, use "Pending Dues" on the Live Floor.</p>
              <p className="text-[11px] font-bold mt-2">Bad debt written off: <span data-k="bad-total" className="text-red-300">₹{inr(badData.reduce((x: number, r: any) => x + num(r.amount), 0))}</span> <span className="text-gray-500">({badData.length} closed)</span></p>
            </div>
          </div>

          {/* DAILY TABLE */}
          <div className={CARD}>
            <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
              <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest">Master Daily Report · {periodLabel}</h3>
              <div className="flex gap-2">
                <button onClick={() => setOldestFirst(!oldestFirst)} className="text-[11px] font-black text-gray-300 bg-[#0B0E14] px-3 py-1.5 rounded-lg border border-[#2D3748] hover:text-white">{oldestFirst ? 'Oldest first' : 'Newest first'}</button>
                <button onClick={downloadCsv} className="text-[11px] font-black text-black bg-white px-3 py-1.5 rounded-lg flex items-center gap-1.5 hover:bg-gray-200"><ArrowDownToLine size={13} /> Download CSV</button>
              </div>
            </div>
            <div className="overflow-x-auto"><table className="w-full text-left" data-k="daily-table">
              <thead><tr><th className={th}>Date</th><th className={`${th} text-right`}>Sales</th><th className={`${th} text-right`}>Cash</th><th className={`${th} text-right`}>UPI</th><th className={`${th} text-right`}>Unpaid</th><th className={`${th} text-right`}>Dues collected</th><th className={`${th} text-right`}>F&B profit</th><th className={`${th} text-right`}>Check</th></tr></thead>
              <tbody>
                <tr className="border-t border-[#1E293B] bg-orange-500/5"><td className={`${td} text-orange-400`}>TOTAL</td><td className={`${td} text-right`}>₹{inr(cur.sales)}</td><td className={`${td} text-right`}>₹{inr(cur.cash)}</td><td className={`${td} text-right`}>₹{inr(cur.upi)}</td><td className={`${td} text-right text-orange-400`}>₹{inr(cur.unpaid)}</td><td className={`${td} text-right text-emerald-400`}>₹{inr(cur.dues)}</td><td className={`${td} text-right text-[#00D0FF]`}>₹{inr(cur.fnbProfit)}</td><td className={`${td} text-right`}>{checkOk ? '✓' : `₹${inr(checkDiff)}`}</td></tr>
                {dayRowsShown.map((d: Day) => (
                  <tr key={d.date} className="border-t border-[#1E293B]"><td className={`${td} text-white`}>{fmtDayLong(d.date)}</td><td className={`${td} text-right`}>₹{inr(d.sales)}</td><td className={`${td} text-right`}>₹{inr(d.cash)}</td><td className={`${td} text-right`}>₹{inr(d.upi)}</td><td className={`${td} text-right ${d.unpaid > 0 ? 'text-orange-400' : 'text-gray-600'}`}>₹{inr(d.unpaid)}</td><td className={`${td} text-right ${d.dues > 0 ? 'text-emerald-400' : 'text-gray-600'}`}>₹{inr(d.dues)}</td><td className={`${td} text-right text-[#00D0FF]`}>₹{inr(d.fnbProfit)}</td><td className={`${td} text-right ${Math.abs(d.check) < 0.5 ? 'text-emerald-400' : 'text-red-400'}`}>{Math.abs(d.check) < 0.5 ? '✓' : `₹${inr(d.check)}`}</td></tr>))}
              </tbody></table></div>
            {dayRows.length > 31 && <button onClick={() => setShowAllDays(!showAllDays)} className="mt-3 text-xs font-black text-orange-400 hover:text-white">{showAllDays ? 'Show fewer days' : `Show all ${dayRows.length} days`}</button>}
          </div>

          {/* DAILY REPORT (READ ONLY) */}
          <div className={`${CARD} flex flex-col sm:flex-row sm:items-center justify-between gap-3`}>
            <div>
              <h3 className="text-xs font-black text-gray-500 uppercase tracking-widest mb-1">Daily Income Report (WhatsApp format)</h3>
              <p className="text-[11px] text-gray-500 font-bold">Pick any day to see its report. This only reads your records and never changes anything.</p>
            </div>
            <div className="flex items-center gap-2">
              <input type="date" max={today} value={reportDate} onChange={(e: any) => setReportDate(e.target.value)} className="bg-[#0B0E14] text-xs font-bold text-gray-300 p-2.5 rounded-xl border border-[#2D3748] outline-none [color-scheme:dark]" />
              <button data-k="open-report" onClick={() => setReportText(buildReport(reportDate || today, salesData, cafeData))} className="bg-orange-500 text-black px-4 py-2.5 rounded-xl text-xs font-black hover:bg-white transition-all">Show Report</button>
            </div>
          </div>

          {/* DEFINITIONS */}
          <details className={CARD}>
            <summary className="cursor-pointer text-xs font-black text-gray-400 uppercase tracking-widest">How every number is calculated</summary>
            <div className="mt-3 text-xs font-bold text-gray-400 space-y-2 leading-relaxed">
              <p><span className="text-white">Total Sales</span> = gaming + F&B + memberships + other income, counted on the day the session was played or the item was sold. A session counts at its full bill even if the customer paid later.</p>
              <p><span className="text-white">Money Received</span> = the Cash, UPI and card/bank money actually received on that day. It includes old dues collected and advances on sessions that closed that day.</p>
              <p><span className="text-white">Not paid yet (Khata created)</span> = the part of a closed session that was not paid when it was closed.</p>
              <p><span className="text-white">Old dues collected</span> = money received for an earlier unpaid session. It is never counted as a sale again, so your sales are never doubled.</p>
              <p><span className="text-white">Money Check</span> = Sales − Not paid yet + Old dues collected must equal Money Received. If not, the Needs Attention box shows which records are wrong.</p>
              <p><span className="text-white">F&B Profit</span> = the profit saved on each F&B bill (selling price − cost price). <span className="text-white">Average Bill</span> = session bills ÷ number of sessions. <span className="text-white">Khata Pending</span> = the live balances in your Khata list.</p>
              <p><span className="text-white">Compare</span> shows the change against the period just before (Today vs Yesterday, This Month vs the same days of last month).</p>
              <p>Operating profit, expenses, bank and cash balances are on the Finance page.</p>
            </div>
          </details>
        </div>
      </div>

      {/* REPORT POP-UP */}
      {reportText !== null && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setReportText(null)}>
          <div className="bg-[#121824] border border-[#1E293B] rounded-3xl p-5 sm:p-6 w-full max-w-md" onClick={(e: any) => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4"><h3 className="font-black text-lg">Daily Income Report</h3><button onClick={() => setReportText(null)} className="p-2 bg-[#1A2235] rounded-xl text-gray-400 hover:text-white"><X size={18} /></button></div>
            <div data-k="report-text" className="bg-[#0B0E14] border border-[#2D3748] p-4 rounded-2xl font-mono text-xs sm:text-sm text-gray-300 whitespace-pre-wrap break-words">{reportText}</div>
            <button onClick={() => { navigator.clipboard.writeText(reportText); alert('Report copied to clipboard!'); }} className="w-full mt-4 bg-white text-black py-3.5 rounded-xl font-black hover:bg-gray-200 transition-all flex items-center justify-center gap-2 text-sm"><Copy size={16} /> Copy Report</button>
          </div>
        </div>
      )}
    </div>
  );
}
