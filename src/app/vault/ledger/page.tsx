'use client'

import { useEffect, useMemo, useRef, useState } from 'react';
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

// Money in and out, split into cash and bank, for a date range. Same rules as figures().
function splitMovement(a: string, b: string, sales: any[], cafe: any[], exp: any[], loans: any[], invs: any[]) {
  let cash = 0; let bank = 0;
  const inR = (d: string) => d >= a && d <= b;
  const addReceived = (method: string, amt: number) => {
    const p = parseMethod(method, amt);
    if (!p.known) return;
    cash += p.cash; bank += p.upi + p.other;
  };
  sales.forEach((x: any) => {
    if (String(x.status || '').trim() !== 'Completed') return;
    const d = dayOf(x, 'date'); if (!d || !inR(d)) return;
    const raw = num(x.total); const fnb = num(x.fnb_total);
    addReceived(String(x.method || ''), d < LEGACY_CUTOFF ? raw : raw + fnb);
  });
  cafe.forEach((c: any) => {
    const d = dayOf(c, 'date'); if (!d || !inR(d)) return;
    const it = String(c.items || ''); const meth = String(c.method || '').trim();
    if (!it.includes('[Retail]') && (meth.toLowerCase() === 'tab' || it.startsWith('[Tab Update]'))) return;
    addReceived(meth, num(c.total_revenue));
  });
  exp.forEach((e: any) => {
    const d = dayOf(e, 'expense_date'); if (!d || !inR(d)) return;
    if (isCard(e) || isPending(e)) return;
    const amt = num(e.amount); const k = kindOf(e.category);
    if (k === 'deposit') { cash -= amt; bank += amt; return; }
    const sign = k === 'capital' ? 1 : -1;
    const m = String(e.payment_method || '');
    if (m === 'Cash') cash += sign * amt; else bank += sign * amt;
  });
  invs.forEach((i: any) => { const d = dayOf(i, 'purchase_date'); if (d && inR(d)) bank -= num(i.cost); });
  loans.forEach((l: any) => { const d = dayOf(l, 'start_date'); if (d && inR(d)) bank += num(l.principal); });
  return { cash, bank };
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
  return { type: 'Expense', category: EXPENSE_CATS[0].name, amount: '', date: IST.format(new Date()), description: '', method: 'Cash', status: 'Paid', supplier: '', item: '', invCategory: 'PS5' };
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
  const [anchors, setAnchors] = useState<any[]>([]);
  const [balForm, setBalForm] = useState<any>({ date: '', bank: '', cash: '' });
  const [manageTab, setManageTab] = useState('Investments');
  const [editKey, setEditKey] = useState<string | null>(null);
  const [editVals, setEditVals] = useState<any>({});
  const savingRef = useRef(false);
  const [balances, setBalances] = useState<any[]>([]);
  const [bads, setBads] = useState<any[]>([]);
  const [badOpen, setBadOpen] = useState(false);
  // The lender of a repayment: the Lender field if filled, otherwise the Note if it exactly matches a lender you entered
  const lenderOf = (e: any): string => {
    const sup = String(e.supplier || '').trim();
    if (sup) return sup;
    const desc = String(e.description || '').trim().toLowerCase();
    const hit = loans.find((l: any) => String(l.lender || '').trim().toLowerCase() === desc);
    return hit ? String(hit.lender).trim() : '';
  };
  const paidTo = (name: string): number => exp.filter((e: any) => kindOf(e.category) === 'loan' && !isCard(e) && !isPending(e) && lenderOf(e) === name).reduce((x: number, e: any) => x + num(e.amount), 0);
  const [logSearch, setLogSearch] = useState('');
  const [logCat, setLogCat] = useState('All');
  const [logLimit, setLogLimit] = useState(100);
  const [logEdit, setLogEdit] = useState<any>(null);
  const [logVals, setLogVals] = useState<any>({});
  const [today, setToday] = useState(IST.format(new Date()));

  const load = async () => {
    setBusy(true);
    const [s, c, e, l, i, bal, bd, anc] = await Promise.all([fetchAll('sales'), fetchAll('cafe_orders'), fetchAll('expenses'), fetchAll('loans'), fetchAll('investments'), fetchAll('customer_balances'), fetchAll('bad_debts'), fetchAll('cash_anchor')]);
    setAnchors(anc.rows.slice().sort((a: any, b: any) => (String(a.anchor_date) < String(b.anchor_date) ? -1 : 1)));
    setSales(s.rows); setCafe(c.rows); setExp(e.rows); setLoans(l.rows); setInvs(i.rows); setBalances(bal.rows); setBads(bd.failed ? [] : bd.rows);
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
  const latestAnchor = anchors.length ? anchors[anchors.length - 1] : null;
  const anchor = latestAnchor ? { date: String(latestAnchor.anchor_date).slice(0, 10), bank: num(latestAnchor.bank), cash: num(latestAnchor.cash) } : { date: '2000-01-01', bank: 0, cash: 0 };
  const movedSplit = useMemo(() => splitMovement(addDays(anchor.date, 1), today, sales, cafe, exp, loans, invs), [anchor.date, sales, cafe, exp, loans, invs, today]);
  const cashInHand = anchor.cash + movedSplit.cash;
  const bankNow = anchor.bank + movedSplit.bank;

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

  const cashNow = cashInHand + bankNow;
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

  const doSave = async () => {
    if (busy) return;
    const amt = num(form.amount);
    if (!form.date) { setMsg({ ok: false, text: 'Please choose a date.' }); return; }
    if (!(amt > 0)) { setMsg({ ok: false, text: 'Please enter an amount.' }); return; }
    if (form.type === 'Investment' && !form.item.trim()) { setMsg({ ok: false, text: 'Please type what you bought.' }); return; }
    if (form.type === 'New loan' && !form.item.trim()) { setMsg({ ok: false, text: 'Please type the lender name.' }); return; }
    if (form.type !== 'Expense' && form.type !== 'Income' && form.type !== 'Investment' && form.type !== 'New loan' && form.method === 'Credit Card') { setMsg({ ok: false, text: 'Use Cash, UPI or Bank for this type.' }); return; }
    if (looksDuplicate() && !window.confirm('This looks like an entry you already added (same name, amount and date). Save it again anyway?')) return;
    setBusy(true);
    let res: any;
    if (form.type === 'Investment') res = await supabase.from('investments').insert([{ item: form.item.trim(), category: form.invCategory, cost: amt, purchase_date: form.date, note: form.description || null }]);
    else if (form.type === 'New loan') res = await supabase.from('loans').insert([{ lender: form.item.trim(), principal: amt, start_date: form.date, purpose: form.description || null }]);
    else if (form.type === 'Income') res = await supabase.from('sales').insert([{ date: form.date, customer: form.description || 'Manual Income Entry', system: 'Manual', duration: 0, total: amt, fnb_total: 0, status: 'Completed', method: form.method }]);
    else {
      const catMap: Record<string, string> = { 'Loan repayment': 'Loan Repayment', 'Card bill payment': 'Card Bill Payment', 'Drawings': 'Self Drawn', 'Deposit to bank': 'Deposit to Bank', 'Owner money in': 'Owner Capital In' };
      const category = form.type === 'Expense' ? form.category : catMap[form.type];
      res = await supabase.from('expenses').insert([{ expense_date: form.date, category, description: form.description || null, amount: amt, payment_method: form.method, status: form.type === 'Expense' ? form.status : 'Paid', supplier: form.supplier.trim() || null }]);
    }
    setBusy(false);
    if (res && res.error) { setMsg({ ok: false, text: 'Not saved. ' + res.error.message }); return; }
    setMsg({ ok: true, text: 'Saved.' });
    setForm({ ...blankForm(), type: form.type, category: form.category, method: form.method, status: form.status, invCategory: form.invCategory });
    load();
  };

  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    try { await doSave(); } finally { savingRef.current = false; }
  };

  // Warn if the same investment or loan is already in the list
  const looksDuplicate = (): boolean => {
    const amt = num(form.amount);
    if (form.type === 'Investment') return invs.some((i: any) => String(i.item).trim().toLowerCase() === form.item.trim().toLowerCase() && num(i.cost) === amt && i.purchase_date === form.date);
    if (form.type === 'New loan') return loans.some((l: any) => String(l.lender).trim().toLowerCase() === form.item.trim().toLowerCase() && num(l.principal) === amt && l.start_date === form.date);
    return false;
  };

  const saveLog = async (r: any) => {
    const v = logVals;
    const upd = { expense_date: v.expense_date, category: v.category, description: v.description || null, amount: num(v.amount), payment_method: v.payment_method, status: v.status, supplier: v.supplier || null };
    if (!upd.expense_date || !(upd.amount > 0) || !upd.category) { alert('Date, category and amount are required.'); return; }
    const res: any = await supabase.from('expenses').update(upd).eq('id', r.id);
    if (res && res.error) { alert('Not saved: ' + res.error.message); return; }
    setLogEdit(null); load();
  };

  const closeBad = async (name: string, amount: number) => {
    if (busy) return;
    if (!window.confirm(`Close ${name}'s ₹${inr(amount)} as bad debt?\n\nIt will be removed from what is owed to you. Nothing else changes in your sales, cash or profit.`)) return;
    setBusy(true);
    const ins: any = await supabase.from('bad_debts').insert([{ customer_name: name, amount, closed_date: today }]);
    if (ins && ins.error) { setBusy(false); alert('Not closed. Please make sure the bad_debts table is set up.\n\n' + ins.error.message); return; }
    const del: any = await supabase.from('customer_balances').delete().eq('customer_name', name);
    setBusy(false);
    if (del && del.error) { alert('Recorded, but the balance could not be removed: ' + del.error.message); }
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

        <div className="flex items-center gap-2 text-[11px] font-black">
          <span data-k="cmp-gap" className={checkOk ? 'text-emerald-400' : 'text-red-300'}>{checkOk ? '✓ Cash check: ties out' : `Cash check off by ₹${inr(cur.gap)}`}</span>
        </div>

        {loadFailed.length > 0 && <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-xs font-bold p-4 rounded-2xl">Could not load: {loadFailed.join(', ')}. Numbers may be incomplete. Reload.</div>}

        {/* CASH AND BANK: enter once, then it moves by itself */}
        <div className={CARD}>
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 mb-3">
            <div>
              <p className={LABEL}>Cash and bank now</p>
              <p className="text-[11px] text-gray-500 font-bold mt-1">{latestAnchor ? `Counted on ${fmtDay(anchor.date)}. It moves automatically with every sale, expense and payment since then.` : 'No balance entered yet. Count your cash and bank, enter it below, and it will move by itself from then on.'}</p>
            </div>
            <div className="flex items-end gap-2 flex-wrap">
              <input type="date" className={`${inputCls} [color-scheme:dark]`} value={balForm.date || today} onChange={(e: any) => setBalForm({ ...balForm, date: e.target.value })} />
              <input type="number" placeholder="Bank ₹" className={inputCls} value={balForm.bank} onChange={(e: any) => setBalForm({ ...balForm, bank: e.target.value })} />
              <input type="number" placeholder="Cash ₹" className={inputCls} value={balForm.cash} onChange={(e: any) => setBalForm({ ...balForm, cash: e.target.value })} />
              <button onClick={async () => {
                if (!balForm.bank && !balForm.cash) return alert('Enter the bank and cash amounts you counted.');
                const res: any = await supabase.from('cash_anchor').insert([{ anchor_date: balForm.date || today, bank: num(balForm.bank), cash: num(balForm.cash) }]);
                if (res && res.error) return alert('Not saved: ' + res.error.message);
                setBalForm({ date: '', bank: '', cash: '' }); load();
              }} className="bg-emerald-500 text-black px-4 py-3 rounded-xl text-sm font-black">Save balance</button>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="bg-[#0B0E14] border border-[#1E293B] rounded-xl p-3"><p className="text-[10px] text-gray-500 font-black uppercase">Cash in hand</p><p data-k="cash-hand" className="text-xl font-black text-emerald-400">₹{inr(cashInHand)}</p></div>
            <div className="bg-[#0B0E14] border border-[#1E293B] rounded-xl p-3"><p className="text-[10px] text-gray-500 font-black uppercase">Bank</p><p data-k="bank-now" className="text-xl font-black text-[#00D0FF]">₹{inr(bankNow)}</p></div>
            <div className="bg-[#0B0E14] border border-[#1E293B] rounded-xl p-3"><p className="text-[10px] text-gray-500 font-black uppercase">Total available</p><p data-k="total-now" className="text-xl font-black text-white">₹{inr(cashNow)}</p></div>
          </div>
        </div>

        {/* HERO: COST RECOVERED */}
        <div className={`${CARD} border-[#00D0FF]/30`}>
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
            <div>
              <p className={LABEL}>Cost recovered so far</p>
              <p data-k="breakeven" className="text-5xl font-black text-[#00D0FF] mt-1">{pct.toFixed(1)}%</p>
              {investTotal === 0 && <p className="text-xs text-orange-300 font-bold mt-2">No investment entered yet. Add each hardware item (Add entry → Investment) to start the roadmap.</p>}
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
                <div className="bg-[#0B0E14] rounded-xl p-2.5 border border-[#1E293B]"><p className="text-[9px] text-gray-500 font-black uppercase">Months to go</p><p className="font-black text-sm">{investTotal === 0 ? '—' : toGo === 0 ? 'Done' : monthsLeft ?? '—'}</p></div>
                <div className="bg-[#0B0E14] rounded-xl p-2.5 border border-[#1E293B]"><p className="text-[9px] text-gray-500 font-black uppercase">Expected finish</p><p className="font-black text-sm">{investTotal === 0 ? '—' : finishDate ?? 'Not at this pace'}</p></div>
              </div>
              <p className="text-[10px] text-gray-500 font-bold mt-2">Average of your last 3 full months. Changes as your profit changes.</p>
            </div>
          </div>
        </div>

        {/* PERIOD TILES */}
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
          {[
            { k: 'profit', t: `Gross profit · ${R.label}`, v: `₹${inr(cur.gross)}`, c: cur.gross >= 0 ? 'text-emerald-400' : 'text-red-400', s: `Cash + UPI ₹${inr(cur.received)} − F&B bills ₹${inr(cur.fnbBills)} + F&B profit ₹${inr(cur.fnbProfit)}` },
            { k: 'net', t: `Net profit · ${R.label}`, v: `₹${inr(cur.net)}`, c: cur.net >= 0 ? 'text-emerald-400' : 'text-red-400', s: `Gross − fixed, adhoc and other expenses ₹${inr(cur.opexAll)}. Excludes loans and drawings` },
            { k: 'hours', t: `Gaming hours · ${R.label}`, v: `${inr(cur.hours)} hrs`, c: 'text-white', s: `Gaming sales ₹${inr(cur.gamingSales)} (F&B excluded)` },
            { k: 'cash', t: 'Cash + bank now', v: `₹${inr(cashNow)}`, c: 'text-emerald-400', s: `9 Dec balance + movements since` },
            { k: 'owner', t: 'Your money in (lifetime)', v: `₹${inr(exp.filter((e: any) => e.category === 'Owner Capital In').reduce((s: number, e: any) => s + num(e.amount), 0))}`, c: 'text-white', s: `Drawn by you ₹${inr(life.drawPaid)} · not profit` },
            { k: 'loan', t: 'Loans still owed', v: loans.length === 0 ? 'Not entered' : `₹${inr(Math.max(0, owed))}`, c: 'text-orange-400', s: loans.length === 0 ? 'Add your loan: Add entry → New loan' : `${borrowed > 0 ? Math.round((repaid / borrowed) * 100) : 0}% repaid · borrowed ₹${inr(borrowed)} − repaid ₹${inr(repaid)}` },
          ].map((x) => (
            <div key={x.k} className={CARD}>
              <p className={LABEL}>{x.t}</p>
              <p data-k={x.k} className={`text-2xl font-black mt-1 ${x.c}`}>{x.v}</p>
              <p className="text-[10px] text-gray-500 font-bold mt-1">{x.s}</p>
            </div>
          ))}
        </div>

        {showAdd && (
          <div className={CARD}>
            <div className="flex justify-between items-center mb-3"><p className={LABEL}>Add entry</p><button onClick={() => setShowAdd(false)} className="text-gray-500 hover:text-white"><X size={16} /></button></div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <select className={inputCls} value={form.type} onChange={(e: any) => setForm({ ...form, type: e.target.value })}>
                {['Expense', 'Loan repayment', 'Card bill payment', 'Drawings', 'Owner money in', 'Deposit to bank', 'Investment', 'New loan', 'Income'].map((t) => <option key={t}>{t}</option>)}
              </select>
              {form.type === 'Expense' && <select className={inputCls} value={form.category} onChange={(e: any) => setForm({ ...form, category: e.target.value })}>{EXPENSE_CATS.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}</select>}
              {form.type === 'Investment' && <select className={inputCls} value={form.invCategory} onChange={(e: any) => setForm({ ...form, invCategory: e.target.value })}>{['PS5', 'PC', 'Sim rig', 'Games (resale)', 'Other'].map((t) => <option key={t}>{t}</option>)}</select>}
              {(form.type === 'Investment' || form.type === 'New loan') && <input className={inputCls} placeholder={form.type === 'New loan' ? 'Lender' : 'What did you buy?'} value={form.item} onChange={(e: any) => setForm({ ...form, item: e.target.value })} />}
              <input type="date" className={`${inputCls} [color-scheme:dark]`} value={form.date} onChange={(e: any) => setForm({ ...form, date: e.target.value })} />
              <input type="number" placeholder="Amount ₹" className={inputCls} value={form.amount} onChange={(e: any) => setForm({ ...form, amount: e.target.value })} />
              {form.type !== 'Investment' && form.type !== 'New loan' && <select className={inputCls} value={form.method} onChange={(e: any) => setForm({ ...form, method: e.target.value })}>{(form.type === 'Expense' || form.type === 'Income' ? ['Cash', 'UPI', 'Bank', 'Credit Card'] : ['Cash', 'UPI', 'Bank']).map((m) => <option key={m}>{m}</option>)}</select>}
              {form.type === 'Expense' && <select className={inputCls} value={form.status} onChange={(e: any) => setForm({ ...form, status: e.target.value })}><option>Paid</option><option>Pending</option></select>}
              {(isStockType || form.type === 'Loan repayment') && <input className={inputCls} placeholder={form.type === 'Loan repayment' ? 'Who you paid (lender name)' : 'Supplier (optional)'} value={form.supplier} onChange={(e: any) => setForm({ ...form, supplier: e.target.value })} />}
              <input className={`${inputCls} md:col-span-3`} placeholder="Description (optional)" value={form.description} onChange={(e: any) => setForm({ ...form, description: e.target.value })} />
            </div>
            <div className="flex items-center gap-3 mt-3">
              <button onClick={save} disabled={busy} className="bg-emerald-500 text-black px-5 py-3 rounded-xl text-sm font-black disabled:opacity-50">{busy ? 'Saving...' : 'Save'}</button>
              {msg && <span className={`text-xs font-bold ${msg.ok ? 'text-emerald-400' : 'text-red-300'}`}>{msg.text}</span>}
            </div>
          </div>
        )}

        {/* COMPLETE EXPENSE LOG: view, edit and delete any entry */}
        <div className={CARD}>
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4">
            <div>
              <p className={LABEL}>Complete expense log</p>
              <p className="text-[11px] text-gray-500 font-bold mt-1">Click Edit to change any field, then Save. Use the search or category filter to find an entry.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input className={inputCls} placeholder="Search…" value={logSearch} onChange={(e: any) => { setLogSearch(e.target.value); setLogLimit(100); }} />
              <select className={inputCls} value={logCat} onChange={(e: any) => { setLogCat(e.target.value); setLogLimit(100); }}>
                <option value="All">All categories</option>
                {Array.from(new Set([...EXPENSE_CATS.map((c) => c.name), ...exp.map((e: any) => String(e.category || '')).filter(Boolean)])).sort().map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
          </div>
          {(() => {
            const q = logSearch.trim().toLowerCase();
            const rows = exp
              .filter((e: any) => dayOf(e, 'expense_date') && (logCat === 'All' || e.category === logCat) && (!q || `${e.category} ${e.description || ''} ${e.supplier || ''} ${e.amount}`.toLowerCase().includes(q)))
              .slice()
              .sort((a: any, b: any) => { const da = dayOf(a, 'expense_date'); const db2 = dayOf(b, 'expense_date'); return da === db2 ? Number(b.id) - Number(a.id) : (da < db2 ? 1 : -1); });
            const total = rows.reduce((s2: number, e: any) => s2 + num(e.amount), 0);
            const shown = rows.slice(0, logLimit);
            const cellIn = 'w-full bg-[#0B0E14] p-2 rounded-lg border border-[#2D3748] text-xs font-bold text-white outline-none';
            if (rows.length === 0) return <p className="text-sm text-gray-500 font-bold py-6 text-center">No expense entries match.</p>;
            return (
              <>
                <p className="text-[11px] text-gray-500 font-bold mb-2">{rows.length} entr{rows.length === 1 ? 'y' : 'ies'} · total ₹{inr(total)}</p>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-bold whitespace-nowrap">
                    <thead><tr className="text-gray-500 uppercase tracking-widest text-[10px] border-b border-[#1E293B]">
                      <th className="py-2 pr-3">Date</th><th className="pr-3">Category</th><th className="pr-3">Description</th><th className="pr-3 text-right">Amount</th><th className="pr-3">Paid by</th><th className="pr-3">Status</th><th className="text-right">Action</th>
                    </tr></thead>
                    <tbody>
                      {shown.map((e: any) => {
                        if (logEdit === e.id) {
                          const allCats = Array.from(new Set([...EXPENSE_CATS.map((c) => c.name), 'Owner Capital In', ...exp.map((x: any) => String(x.category || '')).filter(Boolean)])).sort();
                          return (
                            <tr key={e.id} className="border-t border-emerald-500/40 bg-emerald-500/5 align-top">
                              <td className="py-2 pr-2"><input type="date" className={cellIn} value={logVals.expense_date} onChange={(x: any) => setLogVals({ ...logVals, expense_date: x.target.value })} /></td>
                              <td className="pr-2"><select className={cellIn} value={logVals.category} onChange={(x: any) => setLogVals({ ...logVals, category: x.target.value })}>{allCats.map((c) => <option key={c} value={c}>{c}</option>)}</select></td>
                              <td className="pr-2"><input className={cellIn} value={logVals.description} onChange={(x: any) => setLogVals({ ...logVals, description: x.target.value })} /><input className={`${cellIn} mt-1`} placeholder="Lender / supplier" value={logVals.supplier} onChange={(x: any) => setLogVals({ ...logVals, supplier: x.target.value })} /></td>
                              <td className="pr-2"><input type="number" className={`${cellIn} text-right`} value={logVals.amount} onChange={(x: any) => setLogVals({ ...logVals, amount: x.target.value })} /></td>
                              <td className="pr-2"><select className={cellIn} value={logVals.payment_method} onChange={(x: any) => setLogVals({ ...logVals, payment_method: x.target.value })}>{['Cash', 'UPI', 'Bank', 'Credit Card'].map((m) => <option key={m}>{m}</option>)}</select></td>
                              <td className="pr-2"><select className={cellIn} value={logVals.status} onChange={(x: any) => setLogVals({ ...logVals, status: x.target.value })}><option>Paid</option><option>Pending</option></select></td>
                              <td className="text-right"><div className="flex justify-end gap-2"><button onClick={() => saveLog(e)} className="bg-emerald-500 text-black px-3 py-2 rounded-lg text-[11px] font-black">Save</button><button onClick={() => setLogEdit(null)} className="bg-[#1A2235] text-gray-300 px-3 py-2 rounded-lg text-[11px] font-black">Cancel</button></div></td>
                            </tr>
                          );
                        }
                        return (
                          <tr key={e.id} className="border-t border-[#1E293B]">
                            <td className="py-2.5 pr-3 text-gray-400">{dayOf(e, 'expense_date')}</td>
                            <td className="pr-3 text-white">{e.category}</td>
                            <td className="pr-3 text-gray-300">{e.description || ''}{lenderOf(e) ? <span className="text-gray-500"> · {lenderOf(e)}</span> : null}</td>
                            <td className="pr-3 text-right text-red-300">₹{inr(num(e.amount))}</td>
                            <td className="pr-3 text-gray-400">{e.payment_method || ''}</td>
                            <td className="pr-3"><span className={`px-2 py-0.5 rounded text-[10px] ${isCard(e) ? 'bg-orange-500/15 text-orange-300' : isPending(e) ? 'bg-orange-500/15 text-orange-300' : 'bg-emerald-500/15 text-emerald-300'}`}>{isCard(e) ? 'Card' : isPending(e) ? 'Pending' : 'Paid'}</span></td>
                            <td className="text-right"><div className="flex justify-end gap-2">
                              <button onClick={() => { setLogEdit(e.id); setLogVals({ expense_date: dayOf(e, 'expense_date'), category: e.category, description: e.description || '', amount: e.amount, payment_method: e.payment_method || 'Cash', status: e.status || 'Paid', supplier: e.supplier || '' }); }} className="text-[#00D0FF] hover:text-white px-2 py-1 rounded-lg border border-[#2D3748]">Edit</button>
                              <button onClick={() => removeExpense(e.id)} className="text-gray-500 hover:text-red-400 px-2 py-1 rounded-lg border border-[#2D3748]"><Trash2 size={13} /></button>
                            </div></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {rows.length > logLimit && <button onClick={() => setLogLimit(logLimit + 100)} className="mt-3 text-xs font-black text-orange-400 hover:text-white">Show 100 more ({rows.length - logLimit} left)</button>}
              </>
            );
          })()}
        </div>

        {/* LENDERS: what you borrowed, paid and still owe, per person */}
        <div className={CARD}>
          <p className={LABEL}>Lenders · who you borrowed from</p>
          <p className="text-[11px] text-gray-500 font-bold mt-1 mb-3">Paid = loan repayments linked to this name. To link or change one, use Edit in the expense log and fill Lender.</p>
          {(() => {
            const names = Array.from(new Set([...loans.map((l: any) => String(l.lender || '').trim()), ...exp.filter((e: any) => kindOf(e.category) === 'loan').map((e: any) => lenderOf(e))].filter(Boolean))).sort();
            const repays = exp.filter((e: any) => kindOf(e.category) === 'loan' && !isCard(e) && !isPending(e));
            const rows = names.map((n) => {
              const borrowed = loans.filter((l: any) => String(l.lender || '').trim() === n).reduce((x: number, l: any) => x + num(l.principal), 0);
              const mine = repays.filter((e: any) => lenderOf(e) === n);
              const paid = mine.reduce((x: number, e: any) => x + num(e.amount), 0);
              return { n, borrowed, paid, owe: borrowed - paid, count: mine.length };
            });
            const unassigned = repays.filter((e: any) => !lenderOf(e)).reduce((x: number, e: any) => x + num(e.amount), 0);
            const totalOwe = rows.reduce((x, r) => x + r.owe, 0);
            if (rows.length === 0) return <p className="text-sm text-orange-300 font-bold">No lenders yet. Add a loan with Add entry → New loan.</p>;
            return (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm font-bold whitespace-nowrap">
                    <thead><tr className="text-gray-500 uppercase tracking-widest text-[10px] border-b border-[#1E293B]"><th className="py-2">Lender</th><th className="text-right">Borrowed</th><th className="text-right">Paid to them</th><th className="text-right">Still owe</th><th className="text-right">Payments</th></tr></thead>
                    <tbody>{rows.map((r) => (
                      <tr key={r.n} className="border-t border-[#1E293B]"><td className="py-2.5 text-white">{r.n}</td><td className="text-right">₹{inr(r.borrowed)}</td><td className="text-right text-emerald-400">₹{inr(r.paid)}</td><td className={`text-right ${r.owe > 0 ? 'text-orange-400' : 'text-emerald-400'}`}>₹{inr(r.owe)}</td><td className="text-right text-gray-400">{r.count}</td></tr>
                    ))}</tbody>
                    <tfoot><tr className="border-t-2 border-[#1E293B]"><td className="py-2.5 font-black">Total</td><td className="text-right font-black">₹{inr(rows.reduce((x, r) => x + r.borrowed, 0))}</td><td className="text-right font-black text-emerald-400">₹{inr(rows.reduce((x, r) => x + r.paid, 0))}</td><td className="text-right font-black text-orange-400">₹{inr(totalOwe)}</td><td></td></tr></tfoot>
                  </table>
                </div>
                {unassigned > 0 && <p className="text-xs text-orange-300 font-bold mt-3">₹{inr(unassigned)} of repayments have no lender name yet. Open the expense log, press Edit, and fill Lender so it counts against the right person.</p>}
              </>
            );
          })()}
        </div>

        {/* MANAGE ENTRIES: edit or delete anything */}
        <div className={CARD}>
          <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
            <p className={LABEL}>Manage entries (edit or delete)</p>
            <div className="flex flex-wrap gap-1.5">
              {['Investments', 'Loans', 'Owner money'].map((t) => (
                <button key={t} onClick={() => { setManageTab(t); setEditKey(null); }} className={`px-3 py-1.5 rounded-lg text-[11px] font-black border ${manageTab === t ? 'bg-emerald-500 text-black border-emerald-500' : 'bg-[#0B0E14] text-gray-400 border-[#2D3748]'}`}>{t}</button>
              ))}
            </div>
          </div>
          {(() => {
            const table = manageTab === 'Investments' ? 'investments' : manageTab === 'Loans' ? 'loans' : 'expenses';
            const list = manageTab === 'Investments' ? invs : manageTab === 'Loans' ? loans
              : manageTab === 'Owner money' ? exp.filter((e: any) => e.category === 'Owner Capital In')
              : exp.slice().sort((a: any, b: any) => (String(b.expense_date) < String(a.expense_date) ? -1 : 1)).slice(0, 150);
            const fields = MANAGE_FIELDS[table];
            const total = list.reduce((s: number, r: any) => s + num(table === 'loans' ? r.principal : table === 'investments' ? r.cost : r.amount), 0);
            const remove = async (r: any) => {
              if (!window.confirm('Delete this entry? This cannot be undone.')) return;
              const res: any = await supabase.from(table).delete().eq('id', r.id);
              if (res && res.error) { alert('Not deleted: ' + res.error.message); return; }
              load();
            };
            const saveEdit = async (r: any) => {
              const upd: any = {};
              fields.forEach((f) => { upd[f.key] = f.type === 'number' ? num(editVals[f.key]) : (editVals[f.key] ?? r[f.key]); });
              const res: any = await supabase.from(table).update(upd).eq('id', r.id);
              if (res && res.error) { alert('Not saved: ' + res.error.message); return; }
              setEditKey(null); load();
            };
            if (list.length === 0) return <p className="text-sm text-gray-500 font-bold">Nothing here yet.</p>;
            return (
              <>
                <p className="text-[11px] text-gray-500 font-bold mb-2">{list.length} entr{list.length === 1 ? 'y' : 'ies'} · total ₹{inr(total)}</p>
                <div className="space-y-2 max-h-[480px] overflow-y-auto pr-1">
                  {list.map((r: any) => {
                    const key = `${table}:${r.id}`;
                    if (editKey === key) return (
                      <div key={key} className="bg-[#0B0E14] border border-emerald-500/40 rounded-xl p-3 grid grid-cols-2 md:grid-cols-3 gap-2">
                        {fields.map((f) => (
                          <label key={f.key} className="text-[10px] text-gray-500 font-black uppercase">{f.label}
                            <input type={f.type} className="w-full mt-1 bg-[#121824] p-2 rounded-lg border border-[#2D3748] text-sm text-white font-bold normal-case outline-none" value={editVals[f.key] ?? (f.type === 'date' ? String(r[f.key] || '').slice(0, 10) : r[f.key] ?? '')} onChange={(e: any) => setEditVals({ ...editVals, [f.key]: e.target.value })} />
                          </label>
                        ))}
                        <div className="col-span-2 md:col-span-3 flex gap-2 mt-1">
                          <button onClick={() => saveEdit(r)} className="bg-emerald-500 text-black px-4 py-2 rounded-lg text-xs font-black">Save changes</button>
                          <button onClick={() => setEditKey(null)} className="bg-[#1A2235] text-gray-300 px-4 py-2 rounded-lg text-xs font-black">Cancel</button>
                        </div>
                      </div>
                    );
                    const label = table === 'investments' ? `${r.item} · ${r.category || ''} · ${String(r.purchase_date || '').slice(0, 10)}`
                      : table === 'loans' ? `${r.lender} · ${String(r.start_date || '').slice(0, 10)}${r.purpose ? ' · ' + r.purpose : ''}`
                      : `${String(r.expense_date || '').slice(0, 10)} · ${r.category}${r.description ? ' · ' + r.description : ''} · ${r.payment_method || ''} · ${r.status || ''}`;
                    const amount = table === 'loans' ? r.principal : table === 'investments' ? r.cost : r.amount;
                    return (
                      <div key={key} className="flex flex-wrap justify-between items-center gap-2 bg-[#0B0E14] border border-[#1E293B] rounded-xl px-3 py-2 text-xs font-bold">
                        <span className="truncate">{label}</span>
                        <div className="flex items-center gap-3">
                          <span className="text-white">₹{inr(num(amount))}</span>
                          <button onClick={() => { const v: any = {}; fields.forEach((f) => { v[f.key] = f.type === 'date' ? String(r[f.key] || '').slice(0, 10) : r[f.key]; }); setEditVals(v); setEditKey(key); }} className="text-[#00D0FF] hover:text-white">Edit</button>
                          <button onClick={() => remove(r)} className="text-gray-500 hover:text-red-400"><Trash2 size={14} /></button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            );
          })()}
        </div>

        {/* OWED TO YOU (KHATA) + BAD DEBT */}
        <div className={CARD}>
          <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
            <p className={LABEL}>Owed to you (Khata)</p>
            <p className="text-[11px] font-black text-gray-400">Bad debt written off: <span data-k="bad-total" className="text-red-300">₹{inr(bads.reduce((x: number, b: any) => x + num(b.amount), 0))}</span></p>
          </div>
          {balances.filter((b: any) => num(b.due_amount) > 0).length === 0 ? (
            <p className="text-sm text-gray-500 font-bold">Nobody owes you money right now.</p>
          ) : (
            <div className="space-y-2">
              {balances.filter((b: any) => num(b.due_amount) > 0).sort((a: any, b: any) => num(b.due_amount) - num(a.due_amount)).map((b: any) => (
                <div key={b.customer_name} className="flex flex-wrap justify-between items-center gap-2 bg-[#0B0E14] border border-[#1E293B] rounded-xl px-3 py-2 text-xs font-bold">
                  <span className="text-white">{b.customer_name}</span>
                  <div className="flex items-center gap-3">
                    <span className="text-orange-400">₹{inr(num(b.due_amount))}</span>
                    <button onClick={() => closeBad(b.customer_name, num(b.due_amount))} className="text-[10px] font-black text-red-300 border border-red-500/40 px-2.5 py-1 rounded-lg hover:bg-red-500/15">Close as bad debt</button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {bads.length > 0 && (
            <div className="mt-4">
              <button onClick={() => setBadOpen(!badOpen)} className="text-[11px] font-black text-gray-400 hover:text-white">{badOpen ? 'Hide' : 'Show'} closed bad debts ({bads.length})</button>
              {badOpen && (
                <div className="space-y-1.5 mt-2">
                  {bads.slice().reverse().map((b: any) => (
                    <div key={b.id} className="flex justify-between text-xs font-bold text-gray-400 px-3 py-1.5 border-t border-[#1E293B]"><span>{b.customer_name} · {String(b.closed_date || '').slice(0, 10)}</span><span className="text-red-300">₹{inr(num(b.amount))}</span></div>
                  ))}
                </div>
              )}
            </div>
          )}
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
            <p className={LABEL}>F&amp;B stock · {R.label}</p>
            <div className="grid grid-cols-3 gap-3 mt-3">
              <div><p className="text-[10px] text-gray-500 font-black uppercase">Bought</p><p data-k="fnb-bought" className="text-2xl font-black text-white">₹{inr(cur.stockAll)}</p></div>
              <div><p className="text-[10px] text-gray-500 font-black uppercase">Sold (cost)</p><p className="text-2xl font-black text-white">₹{inr(cur.cogs)}</p></div>
              <div><p className="text-[10px] text-gray-500 font-black uppercase">Added to shelf</p><p className={`text-2xl font-black ${cur.stockAll - cur.cogs >= 0 ? 'text-orange-400' : 'text-emerald-400'}`}>₹{inr(cur.stockAll - cur.cogs)}</p></div>
            </div>
            <p className="text-[11px] text-gray-500 font-bold mt-3">Negative on the shelf means you sold more stock than you bought in this period (opening stock running down).</p>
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
                <div key={l.id}><div className="flex justify-between text-xs font-bold"><span>{l.lender}</span><span>₹{inr(num(l.principal))}</span></div><Bar value={paidTo(String(l.lender || '').trim())} max={num(l.principal) || 1} color="#34D399" /><p className="text-[10px] text-gray-500 font-bold mt-0.5">Paid ₹{inr(paidTo(String(l.lender || '').trim()))} · owe ₹{inr(Math.max(0, num(l.principal) - paidTo(String(l.lender || '').trim())))}</p></div>
              ))}
            </div>
            <p className="text-[11px] text-gray-500 font-bold mt-3">Repaid ₹{inr(repaid)} of ₹{inr(borrowed)} · still owed ₹{inr(owed)}</p>
          </div>
        </div>


      </div>
      </div>
    </div>
  );
}

const MANAGE_FIELDS: Record<string, { key: string; label: string; type: string }[]> = {
  investments: [{ key: 'item', label: 'Item', type: 'text' }, { key: 'category', label: 'Category', type: 'text' }, { key: 'cost', label: 'Cost ₹', type: 'number' }, { key: 'purchase_date', label: 'Date', type: 'date' }],
  loans: [{ key: 'lender', label: 'Lender', type: 'text' }, { key: 'principal', label: 'Amount ₹', type: 'number' }, { key: 'start_date', label: 'Date', type: 'date' }, { key: 'purpose', label: 'Purpose', type: 'text' }],
  expenses: [{ key: 'expense_date', label: 'Date', type: 'date' }, { key: 'category', label: 'Category', type: 'text' }, { key: 'amount', label: 'Amount ₹', type: 'number' }, { key: 'payment_method', label: 'Paid by', type: 'text' }, { key: 'status', label: 'Status', type: 'text' }, { key: 'description', label: 'Note', type: 'text' }],
};

function expSum(exp: any[], a: string, b: string, cats: string[]): number {
  let t = 0;
  exp.forEach((e: any) => { const d = dayOf(e, 'expense_date'); if (d && d >= a && d <= b && cats.includes(e.category)) t += num(e.amount); });
  return t;
}
