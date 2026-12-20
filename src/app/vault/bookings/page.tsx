'use client'

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { busyForDay, clashesOn, windowOf, formatTime, parseTime, SYSTEM_LIST, type Busy } from '../../lib/schedule';
import { Gamepad2, Monitor, Users, Check, Lock, Clock } from 'lucide-react';

// Same password as the live floor and inventory
const PIN_HASH = 'a36aef5a11c4073fbe60314fc9df530a9d5f986533594d1f5190742ff9e0e408';
const PIN_KEY = 'gr_pin_ok';
const IST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const DURATIONS = [{ hrs: 1, t: '1 hr' }, { hrs: 1.5, t: '1.5 hr' }, { hrs: 2, t: '2 hr' }, { hrs: 3, t: '3 hr' }];
const SLOTS: string[] = [];
for (let m = 10 * 60; m <= 23 * 60 + 30; m += 30) SLOTS.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);

// Same prices as the live floor. Each extra PS5 controller is charged per hour, half hour included.
function priceFor(system: string, hrs: number, extra = 0): number {
  const full = Math.floor(hrs); const half = hrs % 1 !== 0 ? 1 : 0;
  if (system.startsWith('PC')) return full * 100 + half * 70;
  if (system.startsWith('SIM')) return full * 250 + half * 150;
  return full * (150 + extra * 100) + half * (100 + extra * 100);
}
const isPS = (s: string) => s.startsWith('PS');
const kindOf = (s: string) => (isPS(s) ? 'PlayStation 5' : s.startsWith('PC') ? 'Gaming PC' : 'Racing sim');

async function fetchAll(table: string): Promise<any[]> {
  const out: any[] = []; let start = 0;
  for (let g = 0; g < 50; g++) {
    const res: any = await supabase.from(table).select('*').range(start, start + 999);
    if (res.error || !res.data) break;
    out.push(...res.data);
    if (res.data.length < 1000) break;
    start += 1000;
  }
  return out;
}
function nowMinutes(): number {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  return Number(f.slice(0, 2)) * 60 + Number(f.slice(3, 5));
}
function dayLabel(d: string): { top: string; sub: string } {
  const today = IST.format(new Date()); const tomorrow = IST.format(new Date(Date.now() + 86400000));
  const [y, m, dd] = d.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' });
  const mon = new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });
  return { top: d === today ? 'Today' : d === tomorrow ? 'Tomorrow' : wd, sub: `${dd} ${mon}` };
}
// Phone: digits only, country code 91 removed, max 10 digits
function cleanPhone(raw: string): string {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  return d.slice(0, 10);
}

// WhatsApp confirmation message, exactly as agreed
function messageText(b: any): string {
  const w = windowOf(b.start_time, Number(b.duration || 1));
  const d = String(b.booking_date || '').slice(0, 10).split('-');
  const dateTxt = d.length === 3 ? `${d[2]}/${d[1]}/${d[0]}` : String(b.booking_date || '');
  const hrs = Number(b.duration || 1);
  const durTxt = `${hrs} ${hrs === 1 ? 'Hour' : 'Hours'}`;
  const total = priceFor(b.system_id, hrs, isPS(b.system_id) ? Number(b.controllers || 1) - 1 : 0);
  const adv = Number(b.paid_amount || 0);
  return `Dear *${b.customer_name}*,

Thank you for choosing Gamerarena! Your gaming slot has been successfully secured. Here are your booking details:

📅 *Date:* ${dateTxt}
⏰ *Start Time:* ${w ? formatTime(w.start) : b.start_time}
⏳ *Duration:* ${durTxt}
🎮 *System:* ${b.system_id}
💰 *Total:* ₹${total}${adv > 0 ? `
✅ *Paid in advance:* ₹${adv}
💵 *Balance on arrival:* ₹${Math.max(0, total - adv)}` : ''}

*⚠️ House Rules:*
• *10-Minute Grace Period:* If you arrive more than 10 minutes late, your slot may be reassigned to the next waiting player.
• *Hard Stops:* To ensure everyone gets their turn, sessions must end strictly on time if another gamer is scheduled after you.

See you at the arena! 🎮`;
}

function minLabel(m: number): string {
  const h24 = Math.floor(m / 60); const mm = m % 60;
  const ap = h24 >= 12 ? 'PM' : 'AM'; const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return mm === 0 ? `${h} ${ap}` : `${h}:${String(mm).padStart(2, '0')} ${ap}`;
}
function chipLabel(t: string): string { return minLabel(parseTime(t) || 0); }

// Real overlap only: two bookings clash if they share the same minutes. The 10-minute buffer is not enforced here.
function overlapsOn(sys: string, win: { start: number; end: number }, list: Busy[]): Busy[] {
  return list.filter((x) => x.system === sys && win.start < x.end && x.start < win.end);
}

const glass = 'bg-white/[0.04] border border-white/10 rounded-3xl';
const label = 'text-[10px] font-black uppercase tracking-[0.18em] text-white/40';
const input = 'w-full bg-white/[0.05] border border-white/10 rounded-2xl px-4 py-3 text-[15px] font-semibold text-white placeholder:text-white/30 outline-none focus:border-[#00D0FF]/60';
const pick = (on: boolean) => `rounded-xl text-sm font-black border-2 ${on ? 'border-[#00D0FF] bg-[#00D0FF]/15 text-white' : 'border-white/10 bg-white/[0.03] text-white/70'}`;
const grad = 'bg-gradient-to-r from-[#00D0FF] to-[#7C5CFF] text-black';

export default function BookingsPage() {
  const [unlocked, setUnlocked] = useState(false);
  const [pin, setPin] = useState('');
  const [tab, setTab] = useState<'book' | 'today'>('book');
  const [day, setDay] = useState(IST.format(new Date()));
  const [bookings, setBookings] = useState<any[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(nowMinutes());
  const [editing, setEditing] = useState<any>(null);
  const [tpage, setTpage] = useState(0);
  const [sel, setSel] = useState<any>({ system: '', time: '', dur: 1, controllers: 1, name: '', phone: '', paid: '' });

  useEffect(() => {
    if (sessionStorage.getItem(PIN_KEY) === 'yes') setUnlocked(true);
    const q = new URLSearchParams(window.location.search);
    if (q.get('system') || q.get('time')) setSel((x: any) => ({ ...x, system: q.get('system') || '', time: q.get('time') || '', dur: Number(q.get('dur') || 1) }));
    const t = setInterval(() => setNow(nowMinutes()), 30000);
    return () => clearInterval(t);
  }, []);
  const load = async () => { const [b, s] = await Promise.all([fetchAll('bookings'), fetchAll('sales')]); setBookings(b); setSales(s); };
  useEffect(() => { if (unlocked) load(); }, [unlocked]);

  const unlock = async (e: any) => {
    e.preventDefault();
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin));
    const hex = Array.from(new Uint8Array(buf)).map((x) => x.toString(16).padStart(2, '0')).join('');
    if (hex === PIN_HASH) { sessionStorage.setItem(PIN_KEY, 'yes'); setUnlocked(true); } else alert('Wrong password');
  };

  const isToday = day === IST.format(new Date());
  const dates = useMemo(() => Array.from({ length: 7 }, (_, i) => IST.format(new Date(Date.now() + i * 86400000))), [unlocked]);
  const floorById = useMemo(() => { const m: Record<string, any> = {}; sales.forEach((s) => { m[String(s.id)] = s; }); return m; }, [sales]);
  const dayList = useMemo(() => bookings.filter((b) => String(b.booking_date).slice(0, 10) === day)
    .sort((a, b) => (parseTime(a.start_time) || 0) - (parseTime(b.start_time) || 0)), [bookings, day]);
  const daySales = useMemo(() => sales.filter((s) => String(s.date || '').slice(0, 10) === day && ['Active', 'Reserved'].includes(String(s.status))), [sales, day]);
  const busyList: Busy[] = useMemo(() => busyForDay(day, daySales, bookings), [day, daySales, bookings]);
  const activeOn = (sys: string, except?: any) => daySales.find((s) => s.system === sys && s.status === 'Active' && String(s.id) !== String(except));
  const stateOf = (b: any) => {
    if (b.status === 'Cancelled') return 'Cancelled';
    if (b.status === 'Finished') return 'Finished';
    if (b.status === 'No-Show') return 'Did not come';
    if (b.status === 'Live') { const fs = floorById[String(b.floor_sale_id)]; if (!fs) return 'Booked'; return fs.status === 'Completed' ? 'Finished' : 'On floor'; }
    return 'Booked';
  };

  const upcomingList = useMemo(() => dayList.filter((b) => !['Finished', 'Did not come'].includes(stateOf(b))), [dayList, floorById]);

  // Availability for the chosen system and length (a slot is taken if the booking would clash)
  const slotState = (t: string): 'free' | 'busy' | 'past' => {
    const st = parseTime(t) || 0;
    if (isToday && st < now) return 'past';
    if (!sel.system) return 'free';
    const w = windowOf(t, Number(sel.dur));
    if (!w) return 'free';
    return overlapsOn(sel.system, w, busyList).length ? 'busy' : 'free';
  };
  // Next booking on a system (for the system cards)
  const nextOn = (sys: string) => {
    const list = busyList.filter((x) => x.system === sys && x.end > now).sort((a, b) => a.start - b.start);
    return list[0] ? `${minLabel(list[0].start)} · ${list[0].label}` : null;
  };
  const w = sel.time ? windowOf(sel.time, Number(sel.dur)) : null;
  const price = sel.system ? priceFor(sel.system, Number(sel.dur), isPS(sel.system) ? Number(sel.controllers) - 1 : 0) : 0;
  const clash = w && sel.system ? overlapsOn(sel.system, w, busyList) : [];
  const pastTyped = !!w && isToday && w.start < now;
  const ready = !!sel.system && !!w && !!sel.name.trim() && cleanPhone(sel.phone).length === 10 && clash.length === 0 && !pastTyped;

  const confirm = async () => {
    if (busy || !ready) return;
    setBusy(true);
    const res: any = await supabase.from('bookings').insert([{
      customer_name: sel.name.trim(), phone_number: cleanPhone(sel.phone), system_id: sel.system,
      booking_date: day, start_time: formatTime(w!.start), duration: Number(sel.dur), status: 'Booked',
      controllers: isPS(sel.system) ? Number(sel.controllers) : 1,
      paid_amount: Number(sel.paid) || 0, paid_method: Number(sel.paid) > 0 ? 'Cash' : null,
    }]);
    setBusy(false);
    if (res && res.error) return alert('Could not save: ' + res.error.message);
    setSel({ system: '', time: '', dur: 1, controllers: 1, name: '', phone: '', paid: '' });
    setTab('today'); load();
  };

  const openEdit = (b: any) => {
    const m0 = parseTime(b.start_time) || 0;
    setEditing({ id: b.id, system: b.system_id, time: `${String(Math.floor(m0 / 60)).padStart(2, '0')}:${String(m0 % 60).padStart(2, '0')}`, dur: Number(b.duration || 1), controllers: Number(b.controllers || 1), name: b.customer_name, phone: cleanPhone(b.phone_number), paid: String(b.paid_amount || ''), date: String(b.booking_date).slice(0, 10) });
  };
  const saveEdit = async () => {
    if (!editing || busy) return;
    const ew = windowOf(editing.time, Number(editing.dur));
    if (!ew) return alert('Please type the start time.');
    if (!editing.name.trim()) return alert('Please type the name.');
    if (cleanPhone(editing.phone).length !== 10) return alert('The phone number must be 10 digits.');
    const others = busyForDay(editing.date, daySales, bookings.filter((x) => String(x.id) !== String(editing.id)));
    const hits = overlapsOn(editing.system, ew, others);
    if (hits.length) return alert(`${editing.system} is taken then by ${hits[0].label}. Pick another time.`);
    setBusy(true);
    const res: any = await supabase.from('bookings').update({
      customer_name: editing.name.trim(), phone_number: cleanPhone(editing.phone), system_id: editing.system,
      start_time: formatTime(ew.start), duration: Number(editing.dur), controllers: isPS(editing.system) ? Number(editing.controllers) : 1,
      paid_amount: Number(editing.paid) || 0, paid_method: Number(editing.paid) > 0 ? 'Cash' : null,
    }).eq('id', editing.id);
    setBusy(false);
    if (res && res.error) return alert('Could not save: ' + res.error.message);
    setEditing(null); load();
  };

  const came = async (b: any) => {
    if (busy) return;
    const bw = windowOf(b.start_time, Number(b.duration || 1));
    if (!bw) return alert('The booking time cannot be read.');
    const nm = nowMinutes();
    if (nm >= bw.end) return alert(`This booking ended at ${formatTime(bw.end)}. Move it or cancel it.`);
    const occ = activeOn(b.system_id);
    if (occ) return alert(`${b.system_id} is in use right now by ${occ.customer}.`);
    const hrs = nm <= bw.start ? Number(b.duration || 1) : Math.max(0.5, Math.round(((bw.end - nm) / 60) * 2) / 2);
    const total = priceFor(b.system_id, hrs, isPS(b.system_id) ? Number(b.controllers || 1) - 1 : 0);
    const adv = Number(b.paid_amount || 0);
    setBusy(true);
    const ins: any = await supabase.from('sales').insert([{
      customer: b.customer_name, system: b.system_id, duration: hrs, total, status: 'Active',
      entry_time: formatTime(nm), date: day, fnb_total: 0, fnb_items: '', method: 'Pending',
      ...(adv > 0 ? (b.paid_method === 'UPI' ? { paid_upi: adv } : { paid_cash: adv }) : {}),
    }]).select('id');
    if (ins && ins.error) { setBusy(false); return alert('Could not start on the floor: ' + ins.error.message); }
    const id = ins && ins.data && ins.data[0] ? ins.data[0].id : null;
    await supabase.from('bookings').update({ status: 'Live', floor_sale_id: id }).eq('id', b.id);
    setBusy(false); load();
  };
  const setStatus = async (b: any, status: string) => {
    if (status === 'Cancelled' && !window.confirm(`Cancel ${b.customer_name}?`)) return;
    const res: any = await supabase.from('bookings').update({ status }).eq('id', b.id);
    if (res && res.error) return alert(res.error.message);
    load();
  };
  const cancelLive = async (b: any) => {
    const fs = floorById[String(b.floor_sale_id)];
    if (fs && (Number(fs.fnb_total || 0) > 0 || Number(fs.paid_cash || 0) + Number(fs.paid_upi || 0) > 0)) return alert('Money is on this session. End it on the floor first.');
    if (!window.confirm(`Cancel ${b.customer_name} and take them off ${b.system_id}?`)) return;
    if (fs) await supabase.from('sales').delete().eq('id', fs.id);
    await supabase.from('bookings').update({ status: 'Cancelled', floor_sale_id: null }).eq('id', b.id);
    load();
  };
  const plusHour = async (b: any) => {
    const nd = Number(b.duration || 1) + 1;
    await supabase.from('bookings').update({ duration: nd }).eq('id', b.id);
    const fs = floorById[String(b.floor_sale_id)];
    if (fs && stateOf(b) === 'On floor') {
      const ex = isPS(b.system_id) ? Number(b.controllers || 1) - 1 : 0;
      await supabase.from('sales').update({ duration: Number(fs.duration || 1) + 1, total: Number(fs.total || 0) + priceFor(b.system_id, nd, ex) - priceFor(b.system_id, Number(fs.duration || 1), ex) }).eq('id', fs.id);
    }
    load();
  };

  // Edit panel (Booked bookings only)
  const editPanel = editing ? (() => {
    const ew = editing.time ? windowOf(editing.time, Number(editing.dur)) : null;
    const ed = (k: string, v: any) => setEditing({ ...editing, [k]: v });
    return (
      <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-3">
        <div className="w-full max-w-md bg-[#0B0E14] border border-white/10 rounded-3xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <p className="font-black text-lg">Edit booking</p>
            <button onClick={() => setEditing(null)} className="text-white/50 font-bold px-2">Close</button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {SYSTEM_LIST.map((x) => <button key={x} onClick={() => ed('system', x)} className={`${pick(editing.system === x)} py-2`}>{x}</button>)}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input type="time" step={60} className={input} value={editing.time} onChange={(e: any) => ed('time', e.target.value)} />
            <div className="grid grid-cols-4 gap-1">
              {DURATIONS.map((d) => <button key={d.hrs} onClick={() => ed('dur', d.hrs)} className={`${pick(Number(editing.dur) === d.hrs)} py-2 text-[11px]`}>{d.t}</button>)}
            </div>
          </div>
          {isPS(editing.system) && (
            <div className="flex items-center justify-between rounded-2xl border border-white/10 px-4 py-2">
              <span className="text-sm font-bold text-white/60">Players</span>
              <div className="flex items-center gap-3">
                <button onClick={() => ed('controllers', Math.max(1, editing.controllers - 1))} className="w-8 h-8 rounded-full bg-white/10 font-black">−</button>
                <span className="font-black">{editing.controllers}</span>
                <button onClick={() => ed('controllers', Math.min(4, editing.controllers + 1))} className="w-8 h-8 rounded-full bg-white/10 font-black">+</button>
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <input className={input} placeholder="Name" value={editing.name} onChange={(e: any) => ed('name', e.target.value)} />
            <input className={input} placeholder="Phone (10 digits)" inputMode="numeric" value={editing.phone} onChange={(e: any) => ed('phone', cleanPhone(e.target.value))} />
            <input className={`${input} col-span-2`} placeholder="Paid now ₹" inputMode="numeric" value={editing.paid} onChange={(e: any) => ed('paid', e.target.value)} />
          </div>
          <div className="flex items-center justify-between gap-3 pt-1">
            <div>
              <p className="text-[11px] text-white/40 font-semibold">{ew ? `${formatTime(ew.start)} – ${formatTime(ew.end)} · ${editing.system}` : 'Pick a time'}</p>
              <p className="text-xl font-black">₹{priceFor(editing.system, Number(editing.dur), isPS(editing.system) ? Number(editing.controllers) - 1 : 0)}</p>
            </div>
            <button onClick={saveEdit} disabled={busy} className={`${grad} px-6 py-3 rounded-2xl font-black text-sm disabled:opacity-40`}>{busy ? 'Saving…' : 'Save changes'}</button>
          </div>
        </div>
      </div>
    );
  })() : null;

  if (!unlocked) {
    return (
      <div className="min-h-[100dvh] bg-[#06080E] text-white flex items-center justify-center p-5" style={{ backgroundImage: 'radial-gradient(circle at 20% 0%, rgba(0,208,255,0.18), transparent 45%), radial-gradient(circle at 90% 100%, rgba(124,92,255,0.18), transparent 40%)' }}>
        <form onSubmit={unlock} className={`${glass} p-8 w-full max-w-sm text-center`}>
          <div className={`mx-auto w-14 h-14 rounded-2xl ${grad} flex items-center justify-center mb-4`}><Lock size={22} /></div>
          <h1 className="text-2xl font-black">Bookings</h1>
          <p className="text-sm text-white/40 mt-1 mb-6">Staff access only</p>
          <input type="password" placeholder="Password" className={`${input} text-center mb-3`} value={pin} onChange={(e: any) => setPin(e.target.value)} />
          <button type="submit" className={`w-full ${grad} py-3.5 rounded-2xl font-black`}>Continue</button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] bg-[#06080E] text-white flex flex-col" style={{ backgroundImage: 'radial-gradient(circle at 15% 0%, rgba(0,208,255,0.12), transparent 40%), radial-gradient(circle at 95% 100%, rgba(124,92,255,0.10), transparent 35%)' }}>
      {editPanel}

      {/* top bar */}
      <div className="flex items-center justify-between px-4 pt-4 pb-3">
        <div>
          <p className="text-[11px] font-black tracking-[0.2em] text-white/40 uppercase">Gamerarena</p>
          <h1 className="text-2xl font-black">Bookings</h1>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex bg-white/[0.05] border border-white/10 rounded-2xl p-1">
            <button onClick={() => setTab('book')} className={`px-4 py-2 rounded-xl text-sm font-black ${tab === 'book' ? grad : 'text-white/60'}`}>Book</button>
            <button onClick={() => setTab('today')} className={`px-4 py-2 rounded-xl text-sm font-black ${tab === 'today' ? grad : 'text-white/60'}`}>Today · {upcomingList.length}</button>
          </div>
          <a href="/" className="text-xs font-black text-white/50 px-2">Floor</a>
        </div>
      </div>

      {/* date strip */}
      <div className="flex gap-2 px-4 overflow-x-auto pb-3" style={{ scrollbarWidth: 'none' }}>
        {dates.map((d) => {
          const l = dayLabel(d); const on = d === day;
          return (
            <button key={d} onClick={() => setDay(d)} className={`shrink-0 w-[68px] rounded-2xl py-2.5 text-center border ${on ? 'bg-white text-black border-white' : 'bg-white/[0.04] text-white border-white/10'}`}>
              <div className="text-[11px] font-black opacity-70">{l.top}</div>
              <div className="text-lg font-black leading-tight">{l.sub.split(' ')[0]}</div>
              <div className="text-[10px] font-bold opacity-70">{l.sub.split(' ')[1]}</div>
            </button>
          );
        })}
      </div>

      {tab === 'book' && (
        <div className="flex-1 flex flex-col gap-4 px-4 pb-4">

          {/* 1. system */}
          <div>
            <p className={`${label} mb-2`}>1 · Choose your setup</p>
            <div className="grid grid-cols-3 gap-2">
              {SYSTEM_LIST.map((s) => {
                const on = sel.system === s; const next = nextOn(s);
                return (
                  <button key={s} onClick={() => setSel({ ...sel, dur: sel.dur, system: s })}
                    className={`rounded-2xl p-3 text-left border transition ${on ? 'border-[#00D0FF] bg-[#00D0FF]/10 shadow-[0_0_24px_rgba(0,208,255,0.18)]' : 'border-white/10 bg-white/[0.03]'}`}>
                    <div className="flex items-center justify-between">
                      {s.startsWith('PS') ? <Gamepad2 size={18} className="text-[#00D0FF]" /> : <Monitor size={18} className="text-[#7C5CFF]" />}
                      {on && <Check size={16} className="text-[#00D0FF]" />}
                    </div>
                    <p className="font-black text-base mt-2">{s}</p>
                    <p className="text-[10px] text-white/40 font-semibold truncate">{next ? `Next ${next}` : kindOf(s)}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. time */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <p className={label}>2 · Pick a time</p>
              {sel.system && <p className="text-[11px] font-bold text-white/40">{sel.system} · {isToday ? 'today' : dayLabel(day).sub}</p>}
            </div>
            <div className="flex gap-2 mb-2">
              <input type="time" step={60} className={`${input} !w-40`} value={sel.time} onChange={(e: any) => setSel({ ...sel, time: e.target.value })} />
              <p className="text-[11px] text-white/40 font-semibold self-center">Type any time, or tap a quick pick below.</p>
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1" style={{ scrollbarWidth: 'none' }}>
              {SLOTS.map((t) => {
                const st = slotState(t); const on = sel.time === t;
                return (
                  <button key={t} disabled={st !== 'free'} onClick={() => setSel({ ...sel, time: t })}
                    className={`shrink-0 px-3.5 py-2.5 rounded-xl text-sm font-black border transition
                      ${on ? `${grad} border-transparent` : st === 'free' ? 'border-white/15 bg-white/[0.04] text-white' : 'border-white/5 bg-transparent text-white/20 line-through'}`}>
                    {chipLabel(t)}
                  </button>
                );
              })}
            </div>
            {!sel.system && <p className="text-xs text-white/40 mt-2">Choose a setup to see its free times.</p>}
          </div>

          {/* 3. length and controllers */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className={`${label} mb-2`}>3 · Length</p>
              <div className="grid grid-cols-2 gap-1.5">
                {DURATIONS.map((d) => (
                  <button key={d.hrs} onClick={() => setSel({ ...sel, dur: d.hrs })}
                    className={`rounded-xl py-2 text-sm font-black border ${Number(sel.dur) === d.hrs ? `${grad} border-transparent` : 'border-white/10 bg-white/[0.04]'}`}>{d.t}</button>
                ))}
              </div>
            </div>
            <div>
              <p className={`${label} mb-2`}>Players</p>
              {isPS(sel.system) ? (
                <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3">
                  <div className="flex items-center justify-between">
                    <Users size={18} className="text-white/50" />
                    <div className="flex items-center gap-3">
                      <button onClick={() => setSel({ ...sel, controllers: Math.max(1, sel.controllers - 1) })} className="w-8 h-8 rounded-full bg-white/10 font-black">−</button>
                      <span className="font-black text-lg w-4 text-center">{sel.controllers}</span>
                      <button onClick={() => setSel({ ...sel, controllers: Math.min(4, sel.controllers + 1) })} className="w-8 h-8 rounded-full bg-white/10 font-black">+</button>
                    </div>
                  </div>
                  <p className="text-[10px] text-white/40 font-semibold mt-2">+₹100 per extra controller, per hour</p>
                </div>
              ) : (
                <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3 h-[calc(100%-1.5rem)] flex items-center text-xs text-white/40 font-semibold">One player on this setup</div>
              )}
            </div>
          </div>

          {/* 4. details */}
          <div>
            <p className={`${label} mb-2`}>4 · Who is coming</p>
            <div className="grid grid-cols-2 gap-2">
              <input className={input} placeholder="Name" value={sel.name} onChange={(e: any) => setSel({ ...sel, name: e.target.value })} />
              <input className={input} placeholder="Phone (10 digits)" inputMode="numeric" value={sel.phone} onChange={(e: any) => setSel({ ...sel, phone: cleanPhone(e.target.value) })} />
              <input className={`${input} col-span-2`} placeholder="Paid now ₹ (optional)" inputMode="numeric" value={sel.paid} onChange={(e: any) => setSel({ ...sel, paid: e.target.value })} />
            </div>
          </div>

          {/* summary + confirm */}
          <div className="mt-auto sticky bottom-0 -mx-4 px-4 pt-3 pb-4 bg-[#06080E]/90 backdrop-blur border-t border-white/10">
            {pastTyped && <p className="text-xs font-bold text-orange-300 mb-2">That time has already passed.</p>}
            {!pastTyped && clash.length > 0 && <p className="text-xs font-bold text-orange-300 mb-2">{sel.system} is taken then by {clash[0].label}. Pick another time.</p>}
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] text-white/40 font-semibold truncate">{sel.system ? `${sel.system}${sel.time ? ` · ${formatTime(parseTime(sel.time) || 0)}` : ''} · ${sel.dur} hr${isPS(sel.system) && sel.controllers > 1 ? ` · ${sel.controllers} players` : ''}` : 'Your booking summary'}</p>
                <p className="text-2xl font-black">{price ? `₹${price}` : '₹0'}</p>
              </div>
              <button onClick={confirm} disabled={!ready || busy}
                className={`${grad} px-6 py-3.5 rounded-2xl font-black text-sm disabled:opacity-30 disabled:cursor-not-allowed whitespace-nowrap`}>
                {busy ? 'Saving…' : 'Confirm booking'}
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'today' && (
        <div className="flex-1 px-4 pb-6 space-y-3">
          {upcomingList.length === 0 && <div className={`${glass} p-6 text-center text-white/50 font-semibold`}>No upcoming bookings for this day.</div>}
          {upcomingList.slice(tpage * 5, tpage * 5 + 5).map((b) => {
            const bw = windowOf(b.start_time, Number(b.duration || 1));
            const st = stateOf(b);
            const done = ['Finished', 'Did not come', 'Cancelled'].includes(st);
            const phone = cleanPhone(b.phone_number);
            return (
              <div key={b.id} className={`${glass} p-4 ${done ? 'opacity-50' : ''}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xl font-black">{bw ? `${formatTime(bw.start)} – ${formatTime(bw.end)}` : b.start_time}</p>
                    <p className="font-bold truncate">{b.system_id} · {b.customer_name}</p>
                    {isPS(b.system_id) && Number(b.controllers || 1) > 1 && <p className="text-xs text-white/40 font-semibold">{b.controllers} players</p>}
                  </div>
                  <span className={`text-[11px] font-black px-2.5 py-1 rounded-full whitespace-nowrap ${st === 'On floor' ? 'bg-emerald-400/15 text-emerald-300' : 'bg-[#00D0FF]/15 text-[#00D0FF]'}`}>{st}</span>
                </div>
                {!done && (
                  <div className="flex flex-wrap gap-2 mt-3">
                    {st === 'Booked' && <button onClick={() => came(b)} className={`${grad} px-4 py-2 rounded-xl text-sm font-black`}>Came</button>}
                    {st === 'Booked' && <button onClick={() => openEdit(b)} className="bg-white/[0.06] px-4 py-2 rounded-xl text-sm font-bold text-white">Edit</button>}
                    {st === 'Booked' && <button onClick={() => setStatus(b, 'No-Show')} className="bg-white/[0.06] px-4 py-2 rounded-xl text-sm font-bold text-white/70">Didn't come</button>}
                    {st === 'Booked' && <button onClick={() => setStatus(b, 'Cancelled')} className="bg-white/[0.06] px-4 py-2 rounded-xl text-sm font-bold text-red-300">Cancel</button>}
                    {st === 'On floor' && <button onClick={() => plusHour(b)} className="bg-white/[0.06] px-4 py-2 rounded-xl text-sm font-bold">+1 hour</button>}
                    {st === 'On floor' && <button onClick={() => cancelLive(b)} className="bg-white/[0.06] px-4 py-2 rounded-xl text-sm font-bold text-red-300">Cancel</button>}
                    {phone && <a href={`https://wa.me/91${phone}?text=${encodeURIComponent(messageText(b))}`} target="_blank" rel="noreferrer" className="bg-[#25D366]/90 text-black px-4 py-2 rounded-xl text-sm font-black">WhatsApp</a>}
                    {phone && <button onClick={async () => { try { await navigator.clipboard.writeText(messageText(b)); alert('Message copied. Paste it in WhatsApp.'); } catch (e) { alert(messageText(b)); } }} className="bg-white/[0.06] px-4 py-2 rounded-xl text-sm font-bold text-[#00D0FF]">Copy message</button>}
                  </div>
                )}
              </div>
            );
          })}
          {upcomingList.length > 5 && (
            <div className="flex items-center justify-between pt-1">
              <button disabled={tpage === 0} onClick={() => setTpage(tpage - 1)} className="px-4 py-2 rounded-xl bg-white/[0.06] font-bold text-sm disabled:opacity-30">Previous</button>
              <span className="text-xs text-white/40 font-semibold">{tpage + 1} of {Math.ceil(upcomingList.length / 5)}</span>
              <button disabled={(tpage + 1) * 5 >= upcomingList.length} onClick={() => setTpage(tpage + 1)} className="px-4 py-2 rounded-xl bg-white/[0.06] font-bold text-sm disabled:opacity-30">Next</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
