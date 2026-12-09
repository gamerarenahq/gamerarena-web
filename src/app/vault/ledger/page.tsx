'use client'

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { Lock, AlertCircle, CheckCircle2, Trash2 } from 'lucide-react';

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

  sales.forEach((s: any) => {
    if (String(s.status || '').trim() !== 'Completed') return;
    const d = dayOf(s, 'date'); if (!d || !inR(d)) return;
    const raw = num(s.total); const fnb = num(s.fnb_total);
    const grand = d < LEGACY_CUTOFF ? raw : raw + fnb;
    const p = parseMethod(s.method, grand);
    const rec = p.known ? p.cash + p.upi + p.other : 0;
    salesRec += grand; received += rec; unpaidSales += grand - rec;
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
    if (meth.toLowerCase() === 'tab' || it.startsWith('[Tab Update]')) { cogs += cost; return; }   // F&B eaten on a session
    const p = parseMethod(meth, rev); const rec = p.known ? p.cash + p.upi + p.other : 0;
    salesRec += rev; received += rec; unpaidSales += rev - rec; cogs += cost;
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
  };
}

function periodRange(p: string, today: string) {
  const first = today.slice(0, 8) + '01';
  if (p === 'Lifetime') return { a: '2000-01-01', b: today, label: 'Lifetime' };
  if (p === 'Last Month') {
    const lastEnd = addDays(first, -1);
    return { a: lastEnd.slice(0, 8) + '01', b: lastEnd, label: 'Last month' };
  }
  return { a: first, b: today, label: 'This month' };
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

// ---------------------------------------------------------------------
//  PAGE
// ---------------------------------------------------------------------
function Row({ label, value, tone, strong }: { label: string; value: string; tone?: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 py-1.5 text-sm border-t border-[#1E293B] first:border-t-0 ${strong ? 'font-black' : 'font-bold'}`}>
      <span className="text-gray-400">{label}</span>
      <span className={tone || 'text-white'}>{value}</span>
    </div>
  );
}
const CARD = 'bg-[#121824] border border-[#1E293B] rounded-3xl p-4 sm:p-6';
const LABEL = 'text-[10px] text-gray-500 font-black uppercase tracking-widest';

export default function FinancePage() {
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState<string[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [cafe, setCafe] = useState<any[]>([]);
  const [exp, setExp] = useState<any[]>([]);
  const [loans, setLoans] = useState<any[]>([]);
  const [invs, setInvs] = useState<any[]>([]);
  const [period, setPeriod] = useState('This Month');
  const [form, setForm] = useState<any>(blankForm());
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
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

  const R = useMemo(() => periodRange(period, today), [period, today]);
  const cur = useMemo(() => figures(R.a, R.b, sales, cafe, exp, loans, invs), [R, sales, cafe, exp, loans, invs]);
  const life = useMemo(() => figures('2000-01-01', today, sales, cafe, exp, loans, invs), [sales, cafe, exp, loans, invs, today]);
  const sinceStart = useMemo(() => figures(BUSINESS_START, today, sales, cafe, exp, loans, invs), [sales, cafe, exp, loans, invs, today]);
  const moveSinceAnchor = useMemo(() => figures(addDays(ANCHOR.date, 1), today, sales, cafe, exp, loans, invs), [sales, cafe, exp, loans, invs, today]);

  // Break-even: profit earned since business start against all hardware bought
  const investTotal = invs.reduce((s: number, i: any) => s + num(i.cost), 0);
  const recovered = Math.max(0, sinceStart.profit);
  const pct = investTotal > 0 ? Math.min(100, (recovered / investTotal) * 100) : 0;
  const cashNow = ANCHOR.bank + ANCHOR.cash + moveSinceAnchor.actual;

  // Loans
  const borrowed = loans.reduce((s: number, l: any) => s + num(l.principal), 0);
  const repaid = life.loanPaid;
  const owed = borrowed - repaid;

  // Credit card: unpaid purchases, oldest first, after card payments
  const cardRows = useMemo(() => exp.filter((e: any) => isCard(e) && kindOf(e.category) !== 'cardpay')
    .map((e: any) => ({ ...e, _d: dayOf(e, 'expense_date'), _a: num(e.amount) }))
    .filter((e: any) => e._d).sort((a: any, b: any) => (a._d < b._d ? -1 : 1)), [exp]);
  const cardPaidAll = life.cardPaid;
  const unpaidCard = useMemo(() => {
    let remaining = cardPaidAll; const out: any[] = [];
    cardRows.forEach((r: any) => {
      const cover = Math.min(r._a, remaining); remaining -= cover;
      if (r._a - cover > 0.005) out.push({ ...r, _open: r._a - cover });
    });
    return out;
  }, [cardRows, cardPaidAll]);
  const statements = useMemo(() => {
    const m: Record<string, { due: string; total: number; items: any[] }> = {};
    unpaidCard.forEach((r: any) => { const due = statementDue(r._d); (m[due] = m[due] || { due, total: 0, items: [] }); m[due].total += r._open; m[due].items.push(r); });
    return Object.keys(m).sort().map((k) => m[k]);
  }, [unpaidCard]);
  const cardUnpaidTotal = unpaidCard.reduce((s: number, r: any) => s + r._open, 0);
  const nextStatement = statements.find((s) => s.due >= today) || null;

  // Expense breakdown (this period, operating costs only)
  const expByCat = useMemo(() => {
    const m: Record<string, number> = {};
    exp.forEach((e: any) => { const d = dayOf(e, 'expense_date'); if (!d || d < R.a || d > R.b) return; if (kindOf(e.category) !== 'opex') return; m[e.category] = (m[e.category] || 0) + num(e.amount); });
    return Object.keys(m).map((k) => [k, m[k]] as [string, number]).sort((a, b) => b[1] - a[1]);
  }, [exp, R]);
  const expTotal = expByCat.reduce((s, r) => s + r[1], 0) || 1;

  const stockByCat = useMemo(() => {
    const m: Record<string, number> = {};
    exp.forEach((e: any) => { const d = dayOf(e, 'expense_date'); if (!d || d < R.a || d > R.b) return; if (kindOf(e.category) !== 'stock') return; m[e.category] = (m[e.category] || 0) + num(e.amount); });
    return Object.keys(m).map((k) => [k, m[k]] as [string, number]).sort((a, b) => b[1] - a[1]);
  }, [exp, R]);

  const recent = useMemo(() => exp.filter((e: any) => dayOf(e, 'expense_date')).slice().sort((a: any, b: any) => (dayOf(b, 'expense_date') < dayOf(a, 'expense_date') ? -1 : 1)).slice(0, 40), [exp]);

  // ----- save an entry -----
  const save = async () => {
    if (busy) return;
    const amt = num(form.amount);
    if (!form.date) { setMsg({ ok: false, text: 'Please choose a date.' }); return; }
    if (!(amt > 0) && form.type !== 'Expense' ) { setMsg({ ok: false, text: 'Please enter an amount.' }); return; }
    if (form.type === 'Expense' && !(amt > 0)) { setMsg({ ok: false, text: 'Please enter an amount.' }); return; }
    if (form.type === 'Investment' && !form.item.trim()) { setMsg({ ok: false, text: 'Please type what you bought.' }); return; }
    if (form.type === 'New loan' && !form.item.trim()) { setMsg({ ok: false, text: 'Please type the lender name.' }); return; }
    setBusy(true);
    let res: any;
    if (form.type === 'Investment') {
      res = await supabase.from('investments').insert([{ item: form.item.trim(), category: form.invCategory, cost: amt, purchase_date: form.date, note: form.description || null }]);
    } else if (form.type === 'New loan') {
      res = await supabase.from('loans').insert([{ lender: form.item.trim(), principal: amt, start_date: form.date, purpose: form.description || null }]);
    } else if (form.type === 'Income') {
      res = await supabase.from('sales').insert([{ date: form.date, customer: form.description || 'Manual Income Entry', system: 'Manual', duration: 0, total: amt, fnb_total: 0, status: 'Completed', method: form.method }]);
    } else {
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
    await supabase.from('expenses').delete().eq('id', id);
    load();
  };

  const payStatement = async (s: any) => {
    if (busy) return;
    if (!window.confirm(`Record a card payment of ₹${inr(s.total)} for the bill due ${fmtDay(s.due)}?`)) return;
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
  const catHint = EXPENSE_CATS.find((c) => c.name === form.category)?.hint || '';

  return (
    <div className="min-h-screen w-full bg-[#05070A] text-white font-sans p-4 sm:p-8">
      <div className="max-w-7xl mx-auto flex flex-col gap-5">

        <div className="flex flex-col md:flex-row justify-between md:items-end gap-3">
          <div>
            <h1 className="text-2xl sm:text-3xl font-black">Finance <span className="text-emerald-400">Ledger</span></h1>
            <p className="text-[11px] text-gray-500 font-bold mt-1">{R.label}: {fmtDay(R.a)} to {fmtDay(R.b)} · cash anchored on {fmtDay(ANCHOR.date)}</p>
          </div>
          <select className="bg-[#121824] text-sm font-bold p-2.5 rounded-xl border border-[#1E293B] outline-none" value={period} onChange={(e: any) => setPeriod(e.target.value)}>
            {['This Month', 'Last Month', 'Lifetime'].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>

        {loadFailed.length > 0 && (
          <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-xs font-bold p-4 rounded-2xl">Could not load: {loadFailed.join(', ')}. Numbers may be incomplete. Press reload.</div>
        )}

        {/* BIG NUMBERS */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className={CARD}>
            <p className={LABEL}>Operating profit · {R.label}</p>
            <p data-k="profit" className={`text-3xl font-black mt-2 ${profitTone}`}>₹{inr(cur.profit)}</p>
            <p className="text-[11px] text-gray-500 font-bold mt-1">Sales ₹{inr(cur.salesRec)} − F&B sold ₹{inr(cur.cogs)} − expenses ₹{inr(cur.opexAll)}</p>
          </div>
          <div className={CARD}>
            <p className={LABEL}>Break-even progress</p>
            <p data-k="breakeven" className="text-3xl font-black mt-2 text-[#00D0FF]">{pct.toFixed(1)}%</p>
            <div className="h-2.5 bg-[#0B0E14] rounded-full mt-3 overflow-hidden"><div className="h-full bg-[#00D0FF]" style={{ width: `${pct}%` }} /></div>
            <p className="text-[11px] text-gray-500 font-bold mt-2">₹{inr(recovered)} earned of ₹{inr(investTotal)} invested · ₹{inr(Math.max(0, investTotal - recovered))} to go</p>
          </div>
          <div className={CARD}>
            <p className={LABEL}>Cash + bank now</p>
            <p data-k="cash-now" className="text-3xl font-black mt-2 text-emerald-400">₹{inr(cashNow)}</p>
            <p className="text-[11px] text-gray-500 font-bold mt-1">Your 9 Dec balance ₹{inr(ANCHOR.bank + ANCHOR.cash)} plus movements since</p>
          </div>
          <div className={CARD}>
            <p className={LABEL}>Loans still owed</p>
            <p data-k="loan-owed" className="text-3xl font-black mt-2 text-orange-400">₹{inr(owed)}</p>
            <p className="text-[11px] text-gray-500 font-bold mt-1">Borrowed ₹{inr(borrowed)} − repaid ₹{inr(repaid)}</p>
          </div>
          <div className={`${CARD} md:col-span-2 xl:col-span-2`}>
            <p className={LABEL}>Credit card bill</p>
            <p data-k="card-due" className="text-3xl font-black mt-2 text-orange-400">{nextStatement ? `₹${inr(nextStatement.total)}` : '₹0'}</p>
            <p className="text-[11px] text-gray-500 font-bold mt-1">{nextStatement ? `Due ${fmtDay(nextStatement.due)}` : 'Nothing due'} · total unpaid on card ₹{inr(cardUnpaidTotal)}</p>
            {statements.length > 0 && (
              <div className="mt-3 space-y-1.5">
                {statements.map((s) => (
                  <div key={s.due} className="flex justify-between items-center gap-2 text-xs font-bold bg-[#0B0E14] border border-[#1E293B] rounded-xl px-3 py-2">
                    <span>Due {fmtDay(s.due)} · ₹{inr(s.total)} · {s.items.length} purchase{s.items.length > 1 ? 's' : ''}</span>
                    <button onClick={() => payStatement(s)} className="text-[10px] font-black bg-emerald-500 text-black px-2.5 py-1 rounded-lg">Record payment</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* CASH BRIDGE */}
        <div className={`${CARD} ${checkOk ? 'border-emerald-500/30' : 'border-red-500/50'}`}>
          <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
            <p className={LABEL}>Where the profit went · {R.label}</p>
            <span data-k="gap-status" className={`text-[11px] font-black flex items-center gap-1 ${checkOk ? 'text-emerald-400' : 'text-red-300'}`}>
              {checkOk ? <><CheckCircle2 size={14} /> Ties out to the rupee</> : <><AlertCircle size={14} /> Off by ₹{inr(cur.gap)}</>}
            </span>
          </div>
          <Row label="Operating profit" value={`₹${inr(cur.profit)}`} tone={profitTone} strong />
          <Row label="− Sales not yet paid (Khata)" value={`₹${inr(cur.dRec)}`} tone="text-orange-400" />
          <Row label="− Stock bought, not yet sold" value={`₹${inr(cur.stockAll - cur.cogs)}`} tone="text-orange-400" />
          <Row label="+ Bills not yet paid (card / pending)" value={`₹${inr(cur.stockUnpaid + cur.opexUnpaid)}`} tone="text-emerald-400" />
          <Row label="− Loan repayments paid" value={`₹${inr(cur.loanPaid)}`} tone="text-orange-400" />
          <Row label="− Self drawn" value={`₹${inr(cur.drawPaid)}`} tone="text-orange-400" />
          <Row label="− Card bills paid" value={`₹${inr(cur.cardPaid)}`} tone="text-orange-400" />
          <Row label="− Hardware / investments bought" value={`₹${inr(cur.invest)}`} tone="text-orange-400" />
          <Row label="+ New loans received" value={`₹${inr(cur.loansIn)}`} tone="text-emerald-400" />
          <Row label="± Balance corrections" value={`₹${inr(cur.capital)}`} />
          <Row label="= Cash movement (bridge)" value={`₹${inr(cur.derived)}`} strong />
          <Row label="Cash movement (counted from money received and paid)" value={`₹${inr(cur.actual)}`} strong />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* EXPENSES */}
          <div className={CARD}>
            <p className={LABEL}>Operating expenses · {R.label}</p>
            <p className="text-[11px] text-gray-500 font-bold mt-1 mb-3">Stock purchases are not here. They are in the F&B section below.</p>
            {expByCat.length === 0 ? <p className="text-sm text-gray-500 font-bold">No expenses in this period.</p> : expByCat.map(([k, v]) => (
              <div key={k} className="mb-2.5">
                <div className="flex justify-between text-xs font-bold"><span>{k}</span><span>₹{inr(v)} · {Math.round((v / expTotal) * 100)}%</span></div>
                <div className="h-1.5 bg-[#0B0E14] rounded-full mt-1"><div className="h-full bg-orange-500 rounded-full" style={{ width: `${(v / expTotal) * 100}%` }} /></div>
              </div>
            ))}
            <p className="text-sm font-black mt-3 border-t border-[#1E293B] pt-2">Total ₹{inr(cur.opexAll)}</p>
          </div>

          {/* F&B STOCK */}
          <div className={CARD}>
            <p className={LABEL}>F&amp;B purchases · {R.label}</p>
            <p className="text-[11px] text-gray-500 font-bold mt-1 mb-3">Bought stock. It becomes cost only when sold.</p>
            {stockByCat.length === 0 ? <p className="text-sm text-gray-500 font-bold">No stock bought in this period.</p> : stockByCat.map(([k, v]) => (
              <Row key={k} label={k} value={`₹${inr(v)}`} />
            ))}
            <Row label="Bought in total" value={`₹${inr(cur.stockAll)}`} strong />
            <Row label="Sold (cost of F&B sold)" value={`₹${inr(cur.cogs)}`} />
            <Row label="Added to shelf this period" value={`₹${inr(cur.stockAll - cur.cogs)}`} tone={cur.stockAll - cur.cogs > 0 ? 'text-orange-400' : 'text-emerald-400'} />
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* LOANS */}
          <div className={CARD}>
            <p className={LABEL}>Loans vault</p>
            {loans.length === 0 && <p className="text-xs text-orange-300 font-bold mt-2">No loan added yet. Add your ₹7,90,000 loan with the form below (type New loan).</p>}
            <div className="mt-3 space-y-1.5">
              {loans.map((l: any) => (
                <div key={l.id} className="flex justify-between text-sm font-bold bg-[#0B0E14] border border-[#1E293B] rounded-xl px-3 py-2">
                  <span>{l.lender} <span className="text-gray-500 text-[11px]">· {l.start_date} {l.purpose ? '· ' + l.purpose : ''}</span></span>
                  <span>₹{inr(num(l.principal))}</span>
                </div>
              ))}
            </div>
            <Row label="Total borrowed" value={`₹${inr(borrowed)}`} />
            <Row label="Repaid (all Loan Repayment entries)" value={`₹${inr(repaid)}`} />
            <Row label="Still owed" value={`₹${inr(owed)}`} tone="text-orange-400" strong />
          </div>

          {/* INVESTMENTS */}
          <div className={CARD}>
            <p className={LABEL}>Hardware and investments · break-even base</p>
            <div className="mt-3 space-y-1.5">
              {invs.length === 0 && <p className="text-xs text-orange-300 font-bold">None added yet.</p>}
              {invs.map((i: any) => (
                <div key={i.id} className="flex justify-between text-sm font-bold bg-[#0B0E14] border border-[#1E293B] rounded-xl px-3 py-2">
                  <span>{i.item} <span className="text-gray-500 text-[11px]">· {i.category} · {i.purchase_date}</span></span>
                  <span>₹{inr(num(i.cost))}</span>
                </div>
              ))}
            </div>
            <Row label="Total invested" value={`₹${inr(investTotal)}`} strong />
          </div>
        </div>

        {/* ADD ENTRY */}
        <div className={CARD}>
          <p className={LABEL}>Add entry</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-3">
            <select className="bg-[#0B0E14] p-3 text-sm font-bold rounded-xl border border-[#2D3748] outline-none" value={form.type} onChange={(e: any) => setForm({ ...form, type: e.target.value })}>
              {['Expense', 'Loan repayment', 'Card bill payment', 'Drawings', 'Deposit to bank', 'Investment', 'New loan', 'Income'].map((t) => <option key={t}>{t}</option>)}
            </select>
            {form.type === 'Expense' && (
              <select className="bg-[#0B0E14] p-3 text-sm font-bold rounded-xl border border-[#2D3748] outline-none" value={form.category} onChange={(e: any) => setForm({ ...form, category: e.target.value })}>
                {EXPENSE_CATS.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
            )}
            {form.type === 'Investment' && (
              <select className="bg-[#0B0E14] p-3 text-sm font-bold rounded-xl border border-[#2D3748] outline-none" value={form.invCategory} onChange={(e: any) => setForm({ ...form, invCategory: e.target.value })}>
                {['PS5', 'PC', 'Sim rig', 'Games (resale)', 'Other'].map((t) => <option key={t}>{t}</option>)}
              </select>
            )}
            {(form.type === 'Investment' || form.type === 'New loan') && (
              <input className="bg-[#0B0E14] p-3 text-sm font-bold rounded-xl border border-[#2D3748] outline-none" placeholder={form.type === 'New loan' ? 'Lender' : 'What did you buy?'} value={form.item} onChange={(e: any) => setForm({ ...form, item: e.target.value })} />
            )}
            <input type="date" className="bg-[#0B0E14] p-3 text-sm font-bold rounded-xl border border-[#2D3748] outline-none [color-scheme:dark]" value={form.date} onChange={(e: any) => setForm({ ...form, date: e.target.value })} />
            <input type="number" placeholder="Amount ₹" className="bg-[#0B0E14] p-3 text-sm font-bold rounded-xl border border-[#2D3748] outline-none" value={form.amount} onChange={(e: any) => setForm({ ...form, amount: e.target.value })} />
            {form.type !== 'Investment' && form.type !== 'New loan' && (
              <select className="bg-[#0B0E14] p-3 text-sm font-bold rounded-xl border border-[#2D3748] outline-none" value={form.method} onChange={(e: any) => setForm({ ...form, method: e.target.value })}>
                {['Cash', 'UPI', 'Bank', 'Credit Card'].map((m) => <option key={m}>{m}</option>)}
              </select>
            )}
            {form.type === 'Expense' && (
              <select className="bg-[#0B0E14] p-3 text-sm font-bold rounded-xl border border-[#2D3748] outline-none" value={form.status} onChange={(e: any) => setForm({ ...form, status: e.target.value })}>
                <option>Paid</option><option>Pending</option>
              </select>
            )}
            {isStockType && (
              <input className="bg-[#0B0E14] p-3 text-sm font-bold rounded-xl border border-[#2D3748] outline-none" placeholder="Supplier (optional)" value={form.supplier} onChange={(e: any) => setForm({ ...form, supplier: e.target.value })} />
            )}
            <input className="bg-[#0B0E14] p-3 text-sm font-bold rounded-xl border border-[#2D3748] outline-none md:col-span-2" placeholder={form.type === 'Investment' ? 'Note (optional)' : 'Description (optional)'} value={form.description} onChange={(e: any) => setForm({ ...form, description: e.target.value })} />
          </div>
          <p className="text-[11px] text-gray-500 font-bold mt-2">{form.type === 'Expense' ? catHint : form.type === 'Investment' ? 'Counts toward break-even. Not an expense.' : form.type === 'New loan' ? 'Adds to what you borrowed.' : form.type === 'Card bill payment' ? 'Pays part of your credit card bill. Not an expense.' : ''}</p>
          <div className="flex items-center gap-3 mt-3">
            <button onClick={save} disabled={busy} className="bg-emerald-500 text-black px-5 py-3 rounded-xl text-sm font-black disabled:opacity-50">{busy ? 'Saving...' : 'Save entry'}</button>
            {msg && <span className={`text-xs font-bold ${msg.ok ? 'text-emerald-400' : 'text-red-300'}`}>{msg.text}</span>}
          </div>
        </div>

        {/* RECENT ENTRIES */}
        <div className={CARD}>
          <p className={LABEL}>Recent expense entries (latest 40)</p>
          <div className="overflow-x-auto mt-3">
            <table className="w-full text-left text-xs font-bold">
              <thead><tr className="text-gray-500 uppercase tracking-widest text-[10px]"><th className="py-2 pr-3">Date</th><th className="pr-3">Category</th><th className="pr-3">Paid by</th><th className="pr-3">Status</th><th className="pr-3 text-right">Amount</th><th></th></tr></thead>
              <tbody>
                {recent.map((e: any) => (
                  <tr key={e.id} className="border-t border-[#1E293B]">
                    <td className="py-2 pr-3 text-gray-400">{dayOf(e, 'expense_date')}</td>
                    <td className="pr-3">{e.category}{e.supplier ? <span className="text-gray-500"> · {e.supplier}</span> : null}</td>
                    <td className="pr-3">{e.payment_method}</td>
                    <td className={`pr-3 ${isPending(e) || isCard(e) ? 'text-orange-400' : 'text-emerald-400'}`}>{isCard(e) ? 'Card' : isPending(e) ? 'Pending' : 'Paid'}</td>
                    <td className="pr-3 text-right">₹{inr(num(e.amount))}</td>
                    <td className="text-right"><button onClick={() => removeExpense(e.id)} className="text-gray-500 hover:text-red-400"><Trash2 size={14} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <details className={CARD}>
          <summary className="cursor-pointer text-xs font-black text-gray-400 uppercase tracking-widest">How the numbers work</summary>
          <div className="mt-3 text-xs font-bold text-gray-400 space-y-2 leading-relaxed">
            <p><span className="text-white">Operating profit</span> = sales earned − cost of F&amp;B actually sold − operating expenses. Stock you buy is not a cost until you sell it.</p>
            <p><span className="text-white">Card:</span> a card purchase is an expense on the day you buy it. Cash leaves only when you record the card bill payment. Statements close on the 12th and are due on the 30th.</p>
            <p><span className="text-white">Break-even</span> = profit earned since 19 March 2026 against all hardware and investments entered. Loans are not subtracted.</p>
            <p><span className="text-white">Cash + bank now</span> = your 9 December balance plus every movement after it.</p>
            <p><span className="text-white">The bridge</span> works two ways: from profit down to cash, and straight from money received and paid. The two must match. If they do not, something is missing a category.</p>
          </div>
        </details>
      </div>
    </div>
  );
}
