'use client'

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { Lock, AlertCircle, CheckCircle2, Trash2, Plus, X, Monitor, Package, BarChart3, Building2 } from 'lucide-react';

// ---------------------------------------------------------------------
//  GAMERARENA FINANCE — every number is built from raw entries.
//
//  Operating profit  = Sales (gaming + F&B + memberships + other, counted when earned)
//                      − cost of F&B actually sold − operating expenses.
//  Stock purchases   are NOT expenses. They become cost only when sold (COGS).
//  Loans, drawings, card bill payments, investments are NOT in profit; they move cash.
//  Cash bridge       Profit → actual cash movement. The gap must be ₹0.
// ---------------------------------------------------------------------

const PIN_HASH = 'fdf668ada3c7140e2f35e13a237d372713f40a9f086827fd3ee961bb7c1e1fb6';
const LEGACY_CUTOFF = '2026-07-18';       // older sessions stored F&B inside "total"
const BUSINESS_START = '2026-03-19';      // hardware bought before business started
const ANCHOR = { date: '2026-12-09', bank: 55110.8, cash: 4200 };   // balances you gave on 9 Dec 2026
const CARD_STATEMENT_DAY = 12;            // statement generated on the 12th
const CARD_DUE_DAY = 30;                  // pay by the 30th

const IST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const EXPENSE_CATS: { name: string; hint: string }[] = [
  { name: 'Salary', hint: 'Monthly pay to staff' },
  { name: 'Electricity', hint: 'Power bills' },
  { name: 'Rent', hint: 'Shop rent' },
  { name: 'Internet', hint: 'Broadband or data' },
  { name: 'Marketing', hint: 'Ads, posters, promotions' },
  { name: 'Repairs', hint: 'Fixing consoles, PCs, chairs' },
  { name: 'Staff food', hint: 'Staff meals' },
  { name: 'Software subscriptions', hint: 'Monthly apps and tools' },
  { name: 'Subscriptions / memberships', hint: 'Deluxe memberships YOU pay for (not customer memberships)' },
  { name: 'Fixed Cost', hint: 'Other fixed bills' },
  { name: 'Adhoc', hint: 'One-off small costs' },
  { name: 'Other', hint: 'Anything else' },
  { name: 'F&B restock - The Hunger Monkey', hint: 'Stock delivered by the cafe. Becomes cost when sold' },
  { name: 'F&B restock - The Brew Bean Cafe', hint: 'Stock delivered by the cafe. Becomes cost when sold' },
  { name: 'F&B restock - Vendor', hint: 'Chips, cold drinks from your vendor. Becomes cost when sold' },
  { name: 'Loan Repayment', hint: 'Repayment of any loan. Reduces loan, not profit' },
  { name: 'Self Drawn', hint: 'Money you take for yourself. Not profit' },
  { name: 'Card Bill Payment', hint: 'Paying the credit card bill. Not profit' },
  { name: 'Deposit to Bank', hint: 'Cash moved into bank. Internal, not profit' },
];

// Decides what an expense row means. Old categories keep working.
function kindOf(cat: any): string {
  const c = String(cat || '').toLowerCase();
  if (c.includes('loan repay')) return 'loan';
  if (c.includes('self') || c.includes('draw')) return 'draw';
  if (c.includes('card bill')) return 'cardpay';
  if (c.includes('deposit')) return 'deposit';
  if (c.includes('capital') || c.includes('auto-sync') || c.includes('correction') || c.includes('opening')) return 'capital';
  if (c.includes('invest') || c.includes('new equipment') || c.includes('new games')) return 'invest';
  if (c.includes('f&b') || c.includes('restock') || c.includes('vendor') || c.includes('chips') || c.includes('drink')) return 'stock';
  return 'opex';
}

function num(v: any): number {
  if (v === null || v === undefined || v === '') return 0;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.-]+/g, ''));
  return isFinite(n) ? n : 0;
}
function inr(n: number): string { return (Math.round((n || 0) * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }
function addDays(d: string, n: number): string {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
}
function fmtDay(d: string): string { const [, m, dd] = d.split('-').map(Number); return `${dd} ${MONTHS[m - 1]}`; }
function dayOf(r: any, field: string): string {
  const v = String(r[field] || r.date || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '';
}

// How a payment method splits into cash, UPI and other
function parseMethod(raw: any, total: number) {
  let m = String(raw || '').trim();
  if (m.startsWith('Member[')) { const i = m.indexOf('] | '); m = i !== -1 ? m.substring(i + 4).trim() : 'Cash'; }
  if (m.startsWith('Split|')) { const p = m.split('|'); return { cash: num(p[1]), upi: num(p[2]), other: 0, known: true }; }
  if (m === 'Cash') return { cash: total, upi: 0, other: 0, known: true };
  if (m === 'UPI') return { cash: 0, upi: total, other: 0, known: true };
  if (['Credit Card', 'Bank', 'Bank Transfer'].includes(m)) return { cash: 0, upi: 0, other: total, known: true };
  return { cash: 0, upi: 0, other: 0, known: false };
}
const isCard = (e: any) => /credit/i.test(String(e.payment_method || ''));
const isPending = (e: any) => String(e.status || '').trim() === 'Pending';

// ---------------------------------------------------------------------
//  THE ENGINE: one function, used for every period
// ---------------------------------------------------------------------
function figures(a: string, b: string, sales: any[], cafe: any[], exp: any[], loans: any[], invs: any[]) {
  const inR = (d: string) => d >= a && d <= b;
  let salesRec = 0; let received = 0; let unpaidSales = 0; let khataRec = 0; let cogs = 0;
  let hours = 0; let gamingSales = 0; let fnbBills = 0; let fnbProfit = 0;

  sales.forEach((s: any) => {
    if (String(s.status || '').trim() !== 'Completed') return;
    const d = dayOf(s, 'date'); if (!d || !inR(d)) return;
    const raw = num(s.total); const fnb = num(s.fnb_total);
    const grand = d < LEGACY_CUTOFF ? raw : raw + fnb;
    const p = parseMethod(s.method, grand);
    const rec = p.known ? p.cash + p.upi + p.other : 0;
    salesRec += grand; received += rec; unpaidSales += grand - rec;
    if (!s.system || String(s.system).toUpperCase() !== 'MANUAL') { hours += num(s.duration); gamingSales += raw - (d < LEGACY_CUTOFF ? fnb : 0); }
    fnbBills += fnb;
  });

  cafe.forEach((c: any) => {
    const d = dayOf(c, 'date'); if (!d || !inR(d)) return;
    const it = String(c.items || ''); const rev = num(c.total_revenue); const cost = num(c.total_cost);
    const meth = String(c.method || '').trim();
    if (it.includes('[Retail]')) {
      const p = parseMethod(meth, rev); const rec = p.known ? p.cash + p.upi + p.other : 0;
      if (it.includes('Khata Paid')) { khataRec += rec; received += rec; return; }
      salesRec += rev; received += rec; unpaidSales += rev - rec; return;
    }
    const pr = isNaN(Number(c.profit)) ? rev - cost : Number(c.profit);
    if (meth.toLowerCase() === 'tab' || it.startsWith('[Tab Update]')) { cogs += cost; fnbProfit += pr; return; }   // F&B eaten on a session
    const p = parseMethod(meth, rev); const rec = p.known ? p.cash + p.upi + p.other : 0;
    salesRec += rev; received += rec; unpaidSales += rev - rec; cogs += cost;
    fnbBills += rev; fnbProfit += pr;   // everything left here is counter F&B
  });

  let opexAll = 0; let opexUnpaid = 0; let stockAll = 0; let stockUnpaid = 0;
  let loanPaid = 0; let drawPaid = 0; let cardPaid = 0; let capital = 0;
  exp.forEach((e: any) => {
    const d = dayOf(e, 'expense_date'); if (!d || !inR(d)) return;
    const amt = num(e.amount); const k = kindOf(e.category);
    const unpaid = isCard(e) || isPending(e);
    if (k === 'opex') { opexAll += amt; if (unpaid) opexUnpaid += amt; }
    else if (k === 'stock') { stockAll += amt; if (unpaid) stockUnpaid += amt; }
    else if (k === 'loan') { if (!unpaid) loanPaid += amt; }
    else if (k === 'draw') { if (!unpaid) drawPaid += amt; }
    else if (k === 'cardpay') { if (!unpaid) cardPaid += amt; }
    else if (k === 'capital') { if (!unpaid) capital += amt; }
  });

  let invest = 0; invs.forEach((i: any) => { const d = dayOf(i, 'purchase_date'); if (d && inR(d)) invest += num(i.cost); });
  let loansIn = 0; loans.forEach((l: any) => { const d = dayOf(l, 'start_date'); if (d && inR(d)) loansIn += num(l.principal); });

  const gross = received - fnbBills + fnbProfit;
  const net = gross - opexAll;
  const opexPaid = opexAll - opexUnpaid;
  const stockPaid = stockAll - stockUnpaid;
  const profit = salesRec - cogs - opexAll;
  const dRec = unpaidSales - khataRec;

  // Route A: from profit, step by step to cash
  const derived = profit - dRec - (stockAll - cogs) + stockUnpaid + opexUnpaid
    - loanPaid - drawPaid - cardPaid - invest + loansIn + capital;
  // Route B: straight from the cash that actually moved
  const actual = received - opexPaid - stockPaid - loanPaid - drawPaid - cardPaid - invest + loansIn + capital;

  return {
    salesRec, received, unpaidSales, khataRec, cogs, opexAll, opexUnpaid, opexPaid,
    stockAll, stockUnpaid, stockPaid, profit, dRec, loanPaid, drawPaid, cardPaid, invest, loansIn, capital,
    derived, actual, gap: derived - actual,
    hours, gamingSales, fnbBills, fnbProfit, gross, net,
  };
}

// Credit card statements: purchase on day D belongs to the statement closing on the 12th on or after D.
function statementDue(d: string): string {
  const [y, m, dd] = d.split('-').map(Number);
  let cy = y; let cm = m;
  if (dd > CARD_STATEMENT_DAY) { cm = m + 1; if (cm > 12) { cm = 1; cy = y + 1; } }
  return `${cy}-${String(cm).padStart(2, '0')}-${String(CARD_DUE_DAY).padStart(2, '0')}`;
}

async function fetchAll(table: string): Promise<{ rows: any[]; failed: boolean }> {
  const rows: any[] = []; let start = 0; const step = 1000;
  for (let guard = 0; guard < 200; guard++) {
    const res: any = await supabase.from(table).select('*').range(start, start + step - 1);
    if (res.error || !res.data) return { rows, failed: true };
    rows.push(...res.data);
    if (res.data.length < step) break;
    start += step;
  }
  return { rows, failed: false };
}


function blankForm() {
  return { type: 'Expense', category: EXPENSE_CATS[0].name, amount: '', date: '', description: '', method: 'Cash', status: 'Paid', supplier: '', item: '', invCategory: 'PS5' };
}

const DOW = (d: string) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)).getUTCDay(); };
function monthStart(d: string) { return d.slice(0, 8) + '01'; }
function monthEnd(d: string) { const [y, m] = d.split('-').map(Number); const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`; }
function shiftMonth(d: string, n: number) { const [y, m] = d.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + n, 1)); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-01`; }
function monthLabel(d: string) { const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }) + ' ' + String(y).slice(2); }

// Every period the dashboard can show
function rangeFor(p: string, today: string, cs: string, ce: string): { a: string; b: string; label: string } {
  const dow = DOW(today); const monday = addDays(today, dow === 0 ? -6 : 1 - dow);
  if (p === 'This Week') return { a: monday, b: today, label: 'This week' };
  if (p === 'Last Week') return { a: addDays(monday, -7), b: addDays(monday, -1), label: 'Last week' };
  if (p === 'This Month') return { a: monthStart(today), b: today, label: 'This month' };
  if (p === 'Last Month') { const s = shiftMonth(today, -1); return { a: s, b: monthEnd(s), label: 'Last month' }; }
  if (p === 'Custom') { if (cs && ce && cs <= ce) return { a: cs, b: ce, label: 'Custom dates' }; return { a: today, b: today, label: 'Custom dates (pick both dates)' }; }
  return { a: '2000-01-01', b: today, label: 'Lifetime' };
}

const PERIODS = ['This Week', 'Last Week', 'This Month', 'Last Month', 'Lifetime', 'Custom'];
const CARD = 'bg-[#121824] border border-[#1E293B] rounded-3xl p-4 sm:p-6';
const LABEL = 'text-[10px] text-gray-500 font-black uppercase tracking-widest';
const inputCls = 'bg-[#0B0E14] p-3 text-sm font-bold rounded-xl border border-[#2D3748] outline-none';

function Bar({ value, max, color }: { value: number; max: number; color: string }) {
  const w = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return <div className="h-2.5 bg-[#0B0E14] rounded-full overflow-hidden"><div className="h-full rounded-full" style={{ width: `${w}%`, background: color }} /></div>;
}

// Month-by-month bars (SVG, no library)
function MonthChart({ months }: { months: { label: string; sales: number; profit: number }[] }) {
  const W = 760; const H = 240; const padL = 56; const padB = 28; const padT = 12;
  const max = Math.max(1, ...months.map((m) => Math.max(m.sales, Math.abs(m.profit))));
  const band = months.length ? (W - padL) / months.length : 0;
  const y = (v: number) => padT + (H - padT - padB) * (1 - Math.max(0, v) / max);
  const zero = y(0);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto">
      {[0, 0.5, 1].map((t) => (
        <g key={t}><line x1={padL} x2={W} y1={y(max * t)} y2={y(max * t)} stroke="#1E293B" />
          <text x={padL - 6} y={y(max * t) + 4} textAnchor="end" fontSize="11" fill="#6B7280">{inr(max * t)}</text></g>
      ))}
      {months.map((m, i) => {
        const x0 = padL + i * band + band * 0.18; const bw = band * 0.32;
        const sy = y(m.sales);
        const py = m.profit >= 0 ? y(m.profit) : zero; const ph = Math.abs(y(m.profit) - zero);
        return (
          <g key={m.label}>
            <rect x={x0} y={sy} width={bw} height={H - padB - sy} fill="#334155"><title>{`${m.label} sales ₹${inr(m.sales)}`}</title></rect>
            <rect x={x0 + bw + 2} y={py} width={bw} height={Math.max(1, ph)} fill={m.profit >= 0 ? '#34D399' : '#F87171'}><title>{`${m.label} profit ₹${inr(m.profit)}`}</title></rect>
            <text x={x0 + bw} y={H - 8} textAnchor="middle" fontSize="10" fill="#9CA3AF">{m.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

export default function FinanceDashboard() {
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState<string[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [cafe, setCafe] = useState<any[]>([]);
  const [exp, setExp] = useState<any[]>([]);
  const [loans, setLoans] = useState<any[]>([]);
  const [invs, setInvs] = useState<any[]>([]);
  const [period, setPeriod] = useState('Lifetime');
  const [cs, setCs] = useState('');
  const [ce, setCe] = useState('');
  const [form, setForm] = useState<any>(blankForm());
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showAdd, setShowAdd] = useState(true);
  const [today, setToday] = useState(IST.format(new Date()));

  const load = async () => {
    setBusy(true);
    const [s, c, e, l, i] = await Promise.all([fetchAll('sales'), fetchAll('cafe_orders'), fetchAll('expenses'), fetchAll('loans'), fetchAll('investments')]);
    setSales(s.rows); setCafe(c.rows); setExp(e.rows); setLoans(l.rows); setInvs(i.rows);
    const f: string[] = [];
    if (s.failed) f.push('Sales'); if (c.failed) f.push('Counter sales'); if (e.failed) f.push('Expenses'); if (l.failed) f.push('Loans'); if (i.failed) f.push('Investments');
    setLoadFailed(f); setToday(IST.format(new Date())); setBusy(false);
  };
  useEffect(() => { if (isUnlocked) load(); }, [isUnlocked]);

  const handleLogin = async (e: any) => {
    e.preventDefault();
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin));
    const hex = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    if (hex === PIN_HASH) setIsUnlocked(true); else alert('Unauthorized Access');
  };

  const R = useMemo(() => rangeFor(period, today, cs, ce), [period, today, cs, ce]);
  const cur = useMemo(() => figures(R.a, R.b, sales, cafe, exp, loans, invs), [R, sales, cafe, exp, loans, invs]);
  const life = useMemo(() => figures('2000-01-01', today, sales, cafe, exp, loans, invs), [sales, cafe, exp, loans, invs, today]);
  const sinceStart = useMemo(() => figures(BUSINESS_START, today, sales, cafe, exp, loans, invs), [sales, cafe, exp, loans, invs, today]);
  const moveSinceAnchor = useMemo(() => figures(addDays(ANCHOR.date, 1), today, sales, cafe, exp, loans, invs), [sales, cafe, exp, loans, invs, today]);

  // Month by month, from business start to this month
  const months = useMemo(() => {
    const out: any[] = []; let m = monthStart(BUSINESS_START); const cur0 = monthStart(today); let guard = 0;
    while (m <= cur0 && guard < 60) {
      const f = figures(m, monthEnd(m), sales, cafe, exp, loans, invs);
      out.push({ key: m, label: monthLabel(m), sales: f.salesRec, ...f, profit: f.net });
      m = shiftMonth(m, 1); guard++;
    }
    return out;
  }, [sales, cafe, exp, loans, invs, today]);

  // Cost recovered and roadmap
  const investTotal = invs.reduce((s: number, i: any) => s + num(i.cost), 0);
  const recovered = Math.max(0, sinceStart.net);
  const pct = investTotal > 0 ? Math.min(100, (recovered / investTotal) * 100) : 0;
  const toGo = Math.max(0, investTotal - recovered);
  const fullMonths = months.filter((m) => m.key < monthStart(today));
  const lastThree = fullMonths.slice(-3);
  const avgMonthly = lastThree.length ? lastThree.reduce((s, m) => s + m.profit, 0) / lastThree.length : 0;
  const monthsLeft = avgMonthly > 0 ? Math.ceil(toGo / avgMonthly) : null;
  const finishDate = monthsLeft !== null ? (() => { const [y, mo] = today.split('-').map(Number); const t = new Date(Date.UTC(y, mo - 1 + monthsLeft, 1)); return t.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }); })() : null;
  const milestones = [25, 50, 75, 100];

  const cashNow = ANCHOR.bank + ANCHOR.cash + moveSinceAnchor.actual;
  const borrowed = loans.reduce((s: number, l: any) => s + num(l.principal), 0);
  const repaid = life.loanPaid;
  const owed = borrowed - repaid;

  const cardRows = useMemo(() => exp.filter((e: any) => isCard(e) && kindOf(e.category) !== 'cardpay')
    .map((e: any) => ({ ...e, _d: dayOf(e, 'expense_date'), _a: num(e.amount) }))
    .filter((e: any) => e._d).sort((a: any, b: any) => (a._d < b._d ? -1 : 1)), [exp]);
  const unpaidCard = useMemo(() => {
    let remaining = life.cardPaid; const out: any[] = [];
    cardRows.forEach((r: any) => { const cover = Math.min(r._a, remaining); remaining -= cover; if (r._a - cover > 0.005) out.push({ ...r, _open: r._a - cover }); });
    return out;
  }, [cardRows, life.cardPaid]);
  const statements = useMemo(() => {
    const m: Record<string, { due: string; total: number; items: any[] }> = {};
    unpaidCard.forEach((r: any) => { const due = statementDue(r._d); (m[due] = m[due] || { due, total: 0, items: [] }); m[due].total += r._open; m[due].items.push(r); });
    return Object.keys(m).sort().map((k) => m[k]);
  }, [unpaidCard]);
  const nextStatement = statements.find((s) => s.due >= today) || null;
  const cardUnpaidTotal = unpaidCard.reduce((s: number, r: any) => s + r._open, 0);

  const catRows = useMemo(() => {
    const m: Record<string, number> = {};
    exp.forEach((e: any) => { const d = dayOf(e, 'expense_date'); if (!d || d < R.a || d > R.b) return; if (kindOf(e.category) !== 'opex') return; m[e.category] = (m[e.category] || 0) + num(e.amount); });
    return Object.keys(m).map((k) => [k, m[k]] as [string, number]).sort((a, b) => b[1] - a[1]);
  }, [exp, R]);
  const catMax = Math.max(1, ...catRows.map((r) => r[1]));

  const stockRows = useMemo(() => {
    const m: Record<string, number> = {};
    exp.forEach((e: any) => { const d = dayOf(e, 'expense_date'); if (!d || d < R.a || d > R.b) return; if (kindOf(e.category) !== 'stock') return; m[e.category] = (m[e.category] || 0) + num(e.amount); });
    return Object.keys(m).map((k) => [k, m[k]] as [string, number]).sort((a, b) => b[1] - a[1]);
  }, [exp, R]);
  const stockMax = Math.max(1, ...stockRows.map((r) => r[1]));

  const recent = useMemo(() => exp.filter((e: any) => dayOf(e, 'expense_date')).slice().sort((a: any, b: any) => (dayOf(b, 'expense_date') < dayOf(a, 'expense_date') ? -1 : 1)).slice(0, 40), [exp]);

  // Side-by-side with the old method: stock bought was treated as an expense
  const oldProfit = cur.salesRec - cur.opexAll - cur.stockAll;
  const oldLifetime = life.salesRec - life.opexAll - life.stockAll;

  const save = async () => {
    if (busy) return;
    const amt = num(form.amount);
    if (!form.date) { setMsg({ ok: false, text: 'Please choose a date.' }); return; }
    if (!(amt > 0)) { setMsg({ ok: false, text: 'Please enter an amount.' }); return; }
    if (form.type === 'Investment' && !form.item.trim()) { setMsg({ ok: false, text: 'Please type what you bought.' }); return; }
    if (form.type === 'New loan' && !form.item.trim()) { setMsg({ ok: false, text: 'Please type the lender name.' }); return; }
    setBusy(true);
    let res: any;
    if (form.type === 'Investment') res = await supabase.from('investments').insert([{ item: form.item.trim(), category: form.invCategory, cost: amt, purchase_date: form.date, note: form.description || null }]);
    else if (form.type === 'New loan') res = await supabase.from('loans').insert([{ lender: form.item.trim(), principal: amt, start_date: form.date, purpose: form.description || null }]);
    else if (form.type === 'Income') res = await supabase.from('sales').insert([{ date: form.date, customer: form.description || 'Manual Income Entry', system: 'Manual', duration: 0, total: amt, fnb_total: 0, status: 'Completed', method: form.method }]);
    else {
      const catMap: Record<string, string> = { 'Loan repayment': 'Loan Repayment', 'Card bill payment': 'Card Bill Payment', 'Drawings': 'Self Drawn', 'Deposit to bank': 'Deposit to Bank' };
      const category = form.type === 'Expense' ? form.category : catMap[form.type];
      res = await supabase.from('expenses').insert([{ expense_date: form.date, category, description: form.description || null, amount: amt, payment_method: form.method, status: form.status, supplier: form.supplier.trim() || null }]);
    }
    setBusy(false);
    if (res && res.error) { setMsg({ ok: false, text: 'Not saved. ' + res.error.message }); return; }
    setMsg({ ok: true, text: 'Saved.' });
    setForm({ ...blankForm(), type: form.type, category: form.category, method: form.method, status: form.status, invCategory: form.invCategory });
    load();
  };

  const removeExpense = async (id: any) => {
    if (!window.confirm('Delete this entry? This cannot be undone.')) return;
    await supabase.from('expenses').delete().eq('id', id); load();
  };

  const payStatement = async (s: any) => {
    if (busy || !window.confirm(`Record a card payment of ₹${inr(s.total)} for the bill due ${fmtDay(s.due)}?`)) return;
    setBusy(true);
    const res: any = await supabase.from('expenses').insert([{ expense_date: today, category: 'Card Bill Payment', description: `Card bill due ${s.due}`, amount: Math.round(s.total * 100) / 100, payment_method: 'Bank', status: 'Paid' }]);
    setBusy(false);
    if (res && res.error) { alert('Not saved: ' + res.error.message); return; }
    load();
  };

  if (!isUnlocked) {
    return (
      <div className="flex h-screen w-screen bg-[#05070A] text-white items-center justify-center p-4">
        <form onSubmit={handleLogin} className="bg-[#121824] p-6 sm:p-8 rounded-3xl border border-emerald-500/30 shadow-2xl w-full max-w-sm text-center">
          <div className="flex justify-center mb-6"><Lock size={40} className="text-emerald-500" /></div>
          <h2 className="text-xl font-black mb-6">Finance Access</h2>
          <input type="password" placeholder="Enter PIN" className="w-full bg-[#0B0E14] p-4 text-center rounded-xl border border-[#2D3748] outline-none font-bold tracking-widest mb-4" value={pin} onChange={(e: any) => setPin(e.target.value)} />
          <button type="submit" className="w-full bg-emerald-500 text-black py-4 rounded-xl font-black">Unlock</button>
        </form>
      </div>
    );
  }

  const profitTone = cur.profit >= 0 ? 'text-emerald-400' : 'text-red-400';
  const checkOk = Math.abs(cur.gap) < 0.5;
  const isStockType = form.type === 'Expense' && kindOf(form.category) === 'stock';

  return (
    <div className="flex flex-col md:flex-row min-h-screen w-full bg-[#05070A] text-white font-sans">
      <div className="hidden md:flex w-16 bg-[#0B0E14] border-r border-[#1E293B] flex-col items-center py-4 shrink-0 gap-4">
        <a href="/" className="p-3 bg-[#1A2235] text-gray-400 hover:text-[#00D0FF] border border-[#2D3748] rounded-xl" title="Live Floor"><Monitor size={20} /></a>
        <a href="/vault/inventory" className="p-3 bg-[#1A2235] text-gray-400 hover:text-[#00D0FF] border border-[#2D3748] rounded-xl" title="Inventory"><Package size={20} /></a>
        <a href="/vault" className="p-3 bg-[#1A2235] text-gray-400 hover:text-orange-500 border border-[#2D3748] rounded-xl" title="Master Vault"><BarChart3 size={20} /></a>
        <div className="p-3 bg-emerald-500/20 text-emerald-400 border border-emerald-500 rounded-xl" title="Finance"><Building2 size={20} /></div>
      </div>
      <div className="md:hidden fixed bottom-0 left-0 right-0 h-16 bg-[#0B0E14] border-t border-[#1E293B] flex items-center justify-around z-40">
        <a href="/" className="p-2.5 text-gray-400" title="Live Floor"><Monitor size={20} /></a>
        <a href="/vault/inventory" className="p-2.5 text-gray-400" title="Inventory"><Package size={20} /></a>
        <a href="/vault" className="p-2.5 text-gray-400" title="Master Vault"><BarChart3 size={20} /></a>
        <div className="p-2.5 text-emerald-400" title="Finance"><Building2 size={20} /></div>
      </div>
      <div className="flex-1 min-w-0 p-4 sm:p-8 pb-24 md:pb-8">
      <div className="max-w-7xl mx-auto flex flex-col gap-5">

        <div className="flex flex-col md:flex-row justify-between md:items-end gap-3">
          <div>
            <h1 className="text-2xl sm:text-3xl font-black">Finance <span className="text-emerald-400">Dashboard</span></h1>
            <p className="text-[11px] text-gray-500 font-bold mt-1">{R.label}: {fmtDay(R.a)} to {fmtDay(R.b)} · business started {fmtDay(BUSINESS_START)}</p>
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            {period === 'Custom' && (<>
              <input type="date" className={`${inputCls} [color-scheme:dark]`} value={cs} onChange={(e: any) => setCs(e.target.value)} />
              <input type="date" className={`${inputCls} [color-scheme:dark]`} value={ce} onChange={(e: any) => setCe(e.target.value)} />
            </>)}
            <select className={inputCls} value={period} onChange={(e: any) => setPeriod(e.target.value)}>
              {PERIODS.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <a href="/vault/ledger/classic" className="text-[11px] font-black text-gray-300 bg-[#121824] px-3 py-2.5 rounded-xl border border-[#1E293B] hover:text-white">Classic view</a>
            <button onClick={() => setShowAdd(!showAdd)} className="text-[11px] font-black text-black bg-emerald-500 px-3 py-2.5 rounded-xl flex items-center gap-1"><Plus size={14} /> Add entry</button>
          </div>
        </div>

        {loadFailed.length > 0 && <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-xs font-bold p-4 rounded-2xl">Could not load: {loadFailed.join(', ')}. Numbers may be incomplete. Reload.</div>}

        {/* HERO: COST RECOVERED */}
        <div className={`${CARD} border-[#00D0FF]/30`}>
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
            <div>
              <p className={LABEL}>Cost recovered so far</p>
              <p data-k="breakeven" className="text-5xl font-black text-[#00D0FF] mt-1">{pct.toFixed(1)}%</p>
              <p className="text-sm font-bold text-gray-300 mt-1">₹{inr(recovered)} earned of ₹{inr(investTotal)} invested · <span className="text-orange-300">₹{inr(toGo)} to go</span></p>
            </div>
            <div className="flex-1 max-w-xl">
              <div className="relative h-5 bg-[#0B0E14] rounded-full border border-[#1E293B]">
                <div className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-[#00D0FF] to-emerald-400" style={{ width: `${pct}%` }} />
                {milestones.map((m) => <div key={m} className="absolute top-0 bottom-0 w-px bg-white/30" style={{ left: `${m}%` }} />)}
              </div>
              <div className="relative h-4 text-[10px] font-black text-gray-500 mt-1">{milestones.map((m) => <span key={m} className="absolute -translate-x-1/2" style={{ left: `${m}%` }}>{m}%</span>)}</div>
              <div className="grid grid-cols-3 gap-3 mt-4 text-center">
                <div className="bg-[#0B0E14] rounded-xl p-2.5 border border-[#1E293B]"><p className="text-[9px] text-gray-500 font-black uppercase">Avg profit / month</p><p className="font-black text-sm">₹{inr(avgMonthly)}</p></div>
                <div className="bg-[#0B0E14] rounded-xl p-2.5 border border-[#1E293B]"><p className="text-[9px] text-gray-500 font-black uppercase">Months to go</p><p className="font-black text-sm">{monthsLeft ?? '—'}</p></div>
                <div className="bg-[#0B0E14] rounded-xl p-2.5 border border-[#1E293B]"><p className="text-[9px] text-gray-500 font-black uppercase">Expected finish</p><p className="font-black text-sm">{finishDate ?? 'Not at this pace'}</p></div>
              </div>
              <p className="text-[10px] text-gray-500 font-bold mt-2">Average of your last 3 full months. Changes as your profit changes.</p>
            </div>
          </div>
        </div>

        {showAdd && (
          <div className={CARD}>
            <div className="flex justify-between items-center mb-3"><p className={LABEL}>Add entry</p><button onClick={() => setShowAdd(false)} className="text-gray-500 hover:text-white"><X size={16} /></button></div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <select className={inputCls} value={form.type} onChange={(e: any) => setForm({ ...form, type: e.target.value })}>
                {['Expense', 'Loan repayment', 'Card bill payment', 'Drawings', 'Deposit to bank', 'Investment', 'New loan', 'Income'].map((t) => <option key={t}>{t}</option>)}
              </select>
              {form.type === 'Expense' && <select className={inputCls} value={form.category} onChange={(e: any) => setForm({ ...form, category: e.target.value })}>{EXPENSE_CATS.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}</select>}
              {form.type === 'Investment' && <select className={inputCls} value={form.invCategory} onChange={(e: any) => setForm({ ...form, invCategory: e.target.value })}>{['PS5', 'PC', 'Sim rig', 'Games (resale)', 'Other'].map((t) => <option key={t}>{t}</option>)}</select>}
              {(form.type === 'Investment' || form.type === 'New loan') && <input className={inputCls} placeholder={form.type === 'New loan' ? 'Lender' : 'What did you buy?'} value={form.item} onChange={(e: any) => setForm({ ...form, item: e.target.value })} />}
              <input type="date" className={`${inputCls} [color-scheme:dark]`} value={form.date} onChange={(e: any) => setForm({ ...form, date: e.target.value })} />
              <input type="number" placeholder="Amount ₹" className={inputCls} value={form.amount} onChange={(e: any) => setForm({ ...form, amount: e.target.value })} />
              {form.type !== 'Investment' && form.type !== 'New loan' && <select className={inputCls} value={form.method} onChange={(e: any) => setForm({ ...form, method: e.target.value })}>{['Cash', 'UPI', 'Bank', 'Credit Card'].map((m) => <option key={m}>{m}</option>)}</select>}
              {form.type === 'Expense' && <select className={inputCls} value={form.status} onChange={(e: any) => setForm({ ...form, status: e.target.value })}><option>Paid</option><option>Pending</option></select>}
              {isStockType && <input className={inputCls} placeholder="Supplier (optional)" value={form.supplier} onChange={(e: any) => setForm({ ...form, supplier: e.target.value })} />}
              <input className={`${inputCls} md:col-span-3`} placeholder="Description (optional)" value={form.description} onChange={(e: any) => setForm({ ...form, description: e.target.value })} />
            </div>
            <div className="flex items-center gap-3 mt-3">
              <button onClick={save} disabled={busy} className="bg-emerald-500 text-black px-5 py-3 rounded-xl text-sm font-black disabled:opacity-50">{busy ? 'Saving...' : 'Save'}</button>
              {msg && <span className={`text-xs font-bold ${msg.ok ? 'text-emerald-400' : 'text-red-300'}`}>{msg.text}</span>}
            </div>
          </div>
        )}

        {/* PERIOD TILES */}
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
          {[
            { k: 'profit', t: `Gross profit · ${R.label}`, v: `₹${inr(cur.gross)}`, c: cur.gross >= 0 ? 'text-emerald-400' : 'text-red-400', s: `Cash + UPI ₹${inr(cur.received)} − F&B bills ₹${inr(cur.fnbBills)} + F&B profit ₹${inr(cur.fnbProfit)}` },
            { k: 'net', t: `Net profit · ${R.label}`, v: `₹${inr(cur.net)}`, c: cur.net >= 0 ? 'text-emerald-400' : 'text-red-400', s: `Gross − fixed, adhoc and other expenses ₹${inr(cur.opexAll)}. Excludes loans and drawings` },
            { k: 'hours', t: `Gaming hours · ${R.label}`, v: `${inr(cur.hours)} hrs`, c: 'text-white', s: `Gaming sales ₹${inr(cur.gamingSales)} (F&B excluded)` },
            { k: 'cash', t: 'Cash + bank now', v: `₹${inr(cashNow)}`, c: 'text-emerald-400', s: `9 Dec balance + movements since` },
            { k: 'loan', t: 'Loans still owed', v: `₹${inr(owed)}`, c: 'text-orange-400', s: `Borrowed ₹${inr(borrowed)} − repaid ₹${inr(repaid)}` },
          ].map((x) => (
            <div key={x.k} className={CARD}>
              <p className={LABEL}>{x.t}</p>
              <p data-k={x.k} className={`text-2xl font-black mt-1 ${x.c}`}>{x.v}</p>
              <p className="text-[10px] text-gray-500 font-bold mt-1">{x.s}</p>
            </div>
          ))}
        </div>

        {/* CARD + SUPPLIERS */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className={CARD}>
            <p className={LABEL}>Credit card bill</p>
            <p data-k="card-due" className="text-3xl font-black mt-1 text-orange-400">{nextStatement ? `₹${inr(nextStatement.total)}` : '₹0'}</p>
            <p className="text-[11px] text-gray-500 font-bold">{nextStatement ? `Due ${fmtDay(nextStatement.due)}` : 'Nothing due'} · unpaid on card in total ₹{inr(cardUnpaidTotal)}</p>
            <div className="mt-3 space-y-1.5">
              {statements.map((s) => (
                <div key={s.due} className="flex justify-between items-center gap-2 text-xs font-bold bg-[#0B0E14] border border-[#1E293B] rounded-xl px-3 py-2">
                  <span>Due {fmtDay(s.due)} · ₹{inr(s.total)} · {s.items.length} item{s.items.length > 1 ? 's' : ''}</span>
                  <button onClick={() => payStatement(s)} className="text-[10px] font-black bg-emerald-500 text-black px-2.5 py-1 rounded-lg">Record payment</button>
                </div>
              ))}
            </div>
          </div>
          <div className={CARD}>
            <p className={LABEL}>F&amp;B purchases · {R.label}</p>
            <div className="mt-3 space-y-2.5">
              {stockRows.length === 0 && <p className="text-sm text-gray-500 font-bold">No stock bought in this period.</p>}
              {stockRows.map(([k, v]) => (
                <div key={k}><div className="flex justify-between text-xs font-bold"><span>{k}</span><span>₹{inr(v)}</span></div><Bar value={v} max={stockMax} color="#00D0FF" /></div>
              ))}
            </div>
            <p className="text-[11px] text-gray-500 font-bold mt-3">Bought ₹{inr(cur.stockAll)} · sold (cost) ₹{inr(cur.cogs)} · added to shelf ₹{inr(cur.stockAll - cur.cogs)}</p>
          </div>
        </div>

        {/* MONTH BY MONTH */}
        <div className={CARD}>
          <div className="flex flex-wrap justify-between items-center gap-2 mb-2">
            <p className={LABEL}>Month by month · since {fmtDay(BUSINESS_START)}</p>
            <div className="flex gap-3 text-[10px] font-black text-gray-500"><span>■ <span className="text-gray-400">Sales</span></span><span className="text-emerald-400">■ Profit</span><span className="text-red-400">■ Loss</span></div>
          </div>
          <MonthChart months={months} />
          <div className="overflow-x-auto mt-4">
            <table className="w-full text-left text-xs font-bold whitespace-nowrap">
              <thead><tr className="text-gray-500 uppercase tracking-widest text-[10px]">
                <th className="py-2 pr-3">Month</th><th className="pr-3 text-right">Sales</th><th className="pr-3 text-right">F&amp;B sold</th><th className="pr-3 text-right">Fixed</th><th className="pr-3 text-right">Adhoc</th><th className="pr-3 text-right">Other exp.</th><th className="pr-3 text-right">Profit</th><th className="pr-3 text-right">Stock bought</th><th className="pr-3 text-right">Loan repaid</th><th className="pr-3 text-right">Drawn</th><th className="pr-3 text-right">Card paid</th><th className="pr-3 text-right">Cash move</th>
              </tr></thead>
              <tbody>
                {months.slice().reverse().map((m) => {
                  const fixed = expSum(exp, m.key, monthEnd(m.key), ['Fixed Cost']);
                  const adhoc = expSum(exp, m.key, monthEnd(m.key), ['Adhoc']);
                  const other = m.opexAll - fixed - adhoc;
                  return (
                    <tr key={m.key} className="border-t border-[#1E293B]">
                      <td className="py-2 pr-3 text-white">{m.label}</td>
                      <td className="pr-3 text-right">₹{inr(m.salesRec)}</td>
                      <td className="pr-3 text-right">₹{inr(m.cogs)}</td>
                      <td className="pr-3 text-right">₹{inr(fixed)}</td>
                      <td className="pr-3 text-right">₹{inr(adhoc)}</td>
                      <td className="pr-3 text-right">₹{inr(other)}</td>
                      <td className={`pr-3 text-right ${m.profit >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>₹{inr(m.profit)}</td>
                      <td className="pr-3 text-right text-[#00D0FF]">₹{inr(m.stockAll)}</td>
                      <td className="pr-3 text-right text-orange-300">₹{inr(m.loanPaid)}</td>
                      <td className="pr-3 text-right text-orange-300">₹{inr(m.drawPaid)}</td>
                      <td className="pr-3 text-right text-orange-300">₹{inr(m.cardPaid)}</td>
                      <td className={`pr-3 text-right ${m.actual >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>₹{inr(m.actual)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* EXPENSES + LOANS */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className={CARD}>
            <p className={LABEL}>Where expenses go · {R.label}</p>
            <div className="mt-3 space-y-2.5">
              {catRows.length === 0 && <p className="text-sm text-gray-500 font-bold">No expenses in this period.</p>}
              {catRows.map(([k, v]) => (
                <div key={k}><div className="flex justify-between text-xs font-bold"><span>{k}</span><span>₹{inr(v)}</span></div><Bar value={v} max={catMax} color="#F97316" /></div>
              ))}
            </div>
            <p className="text-sm font-black mt-3 border-t border-[#1E293B] pt-2">Total ₹{inr(cur.opexAll)}</p>
          </div>
          <div className={CARD}>
            <p className={LABEL}>Loans</p>
            <div className="mt-3 space-y-2.5">
              {loans.length === 0 && <p className="text-xs text-orange-300 font-bold">No loan added yet. Use Add entry → New loan.</p>}
              {loans.map((l: any) => (
                <div key={l.id}><div className="flex justify-between text-xs font-bold"><span>{l.lender}</span><span>₹{inr(num(l.principal))}</span></div><Bar value={repaid / Math.max(1, borrowed) * num(l.principal)} max={num(l.principal) || 1} color="#34D399" /></div>
              ))}
            </div>
            <p className="text-[11px] text-gray-500 font-bold mt-3">Repaid ₹{inr(repaid)} of ₹{inr(borrowed)} · still owed ₹{inr(owed)}</p>
          </div>
        </div>

        {/* COMPARE WITH OLD METHOD */}
        <div className={CARD}>
          <p className={LABEL}>Compare with the old method · {R.label}</p>
          <div className="overflow-x-auto mt-3">
            <table className="w-full text-left text-sm font-bold">
              <thead><tr className="text-gray-500 uppercase tracking-widest text-[10px]"><th className="py-2">Measure</th><th className="text-right">New</th><th className="text-right">Old</th><th className="text-right">Difference</th></tr></thead>
              <tbody>
                <tr className="border-t border-[#1E293B]"><td className="py-2">Earned profit (sales when played) · {R.label}</td><td className="text-right" data-k="cmp-new">₹{inr(cur.profit)}</td><td className="text-right" data-k="cmp-old">₹{inr(oldProfit)}</td><td className="text-right">₹{inr(cur.profit - oldProfit)}</td></tr>
                <tr className="border-t border-[#1E293B]"><td className="py-2">Profit · lifetime</td><td className="text-right">₹{inr(life.profit)}</td><td className="text-right">₹{inr(oldLifetime)}</td><td className="text-right">₹{inr(life.profit - oldLifetime)}</td></tr>
                <tr className="border-t border-[#1E293B]"><td className="py-2">Cash movement check</td><td className="text-right" data-k="cmp-gap">{checkOk ? 'Ties out' : `Gap ₹${inr(cur.gap)}`}</td><td className="text-right text-gray-500">n/a</td><td></td></tr>
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-gray-500 font-bold mt-3">The only difference: the old method counts all stock bought as a cost at purchase. The new method counts only the cost of stock actually sold. The difference equals the stock added to your shelf in the period.</p>
        </div>

        <details className={CARD}>
          <summary className="cursor-pointer text-xs font-black text-gray-400 uppercase tracking-widest">Recent entries and loans/investments</summary>
          <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-bold">
                <thead><tr className="text-gray-500 uppercase tracking-widest text-[10px]"><th className="py-2 pr-3">Date</th><th className="pr-3">Category</th><th className="pr-3">Paid by</th><th className="pr-3 text-right">Amount</th><th></th></tr></thead>
                <tbody>{recent.map((e: any) => (
                  <tr key={e.id} className="border-t border-[#1E293B]"><td className="py-2 pr-3 text-gray-400">{dayOf(e, 'expense_date')}</td><td className="pr-3">{e.category}{isCard(e) ? <span className="text-orange-400"> · card</span> : isPending(e) ? <span className="text-orange-400"> · pending</span> : null}</td><td className="pr-3">{e.payment_method}</td><td className="pr-3 text-right">₹{inr(num(e.amount))}</td><td className="text-right"><button onClick={() => removeExpense(e.id)} className="text-gray-500 hover:text-red-400"><Trash2 size={14} /></button></td></tr>
                ))}</tbody>
              </table>
            </div>
            <div className="space-y-2 text-xs font-bold">
              {invs.map((i: any) => <div key={i.id} className="flex justify-between bg-[#0B0E14] border border-[#1E293B] rounded-xl px-3 py-2"><span>{i.item} · {i.purchase_date}</span><span>₹{inr(num(i.cost))}</span></div>)}
              {loans.map((l: any) => <div key={l.id} className="flex justify-between bg-[#0B0E14] border border-[#1E293B] rounded-xl px-3 py-2"><span>Loan: {l.lender} · {l.start_date}</span><span>₹{inr(num(l.principal))}</span></div>)}
            </div>
          </div>
        </details>
      </div>
      </div>
    </div>
  );
}

function expSum(exp: any[], a: string, b: string, cats: string[]): number {
  let t = 0;
  exp.forEach((e: any) => { const d = dayOf(e, 'expense_date'); if (d && d >= a && d <= b && cats.includes(e.category)) t += num(e.amount); });
  return t;
}
