'use client'

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { busyForDay, clashesOn, suggestFree, windowOf, formatTime, parseTime, SYSTEM_LIST, type Busy } from '../../lib/schedule';

// Same password as the live floor and inventory
const PIN_HASH = 'a36aef5a11c4073fbe60314fc9df530a9d5f986533594d1f5190742ff9e0e408';
const PIN_KEY = 'gr_pin_ok';
const IST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const LENGTHS = [{ hrs: 1, t: '1 hr' }, { hrs: 1.5, t: '1.5 hr' }, { hrs: 2, t: '2 hr' }, { hrs: 3, t: '3 hr' }];
const LATE_MIN = 15;

// Same prices as the live floor. PS5: each extra controller is charged per hour, half hour included.
function priceFor(system: string, hrs: number, extra = 0): number {
  const full = Math.floor(hrs); const half = hrs % 1 !== 0 ? 1 : 0;
  if (system.startsWith('PC')) return full * 100 + half * 70;
  if (system.startsWith('SIM')) return full * 250 + half * 150;
  return full * (150 + extra * 100) + half * (100 + extra * 100);
}
const isPS = (s: string) => s.startsWith('PS');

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
function messageText(b: any): string {
  const w = windowOf(b.start_time, Number(b.duration || 1));
  return `Hi ${b.customer_name}, your gaming slot at Gamerarena is booked.\n\n🕒 ${w ? formatTime(w.start) + ' to ' + formatTime(w.end) : b.start_time}\n🎮 ${b.system_id}\n\nPlease arrive 5 minutes early. See you at Gamerarena!`;
}

const box = 'bg-[#121824] border border-[#1E293B] rounded-2xl';
const field = 'w-full bg-[#0B0E14] border border-[#2D3748] rounded-xl px-3 py-2.5 text-sm font-bold text-white outline-none';
const pick = (on: boolean) => `rounded-xl font-black text-sm border-2 ${on ? 'border-[#00D0FF] bg-[#00D0FF]/15 text-white' : 'border-[#2D3748] bg-[#0B0E14] text-gray-300'}`;

export default function BookingsPage() {
  const [unlocked, setUnlocked] = useState(false);
  const [pin, setPin] = useState('');
  const [tab, setTab] = useState<'new' | 'list'>('new');
  const [day, setDay] = useState(IST.format(new Date()));
  const [bookings, setBookings] = useState<any[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(nowMinutes());
  const [page, setPage] = useState(0);
  const [f, setF] = useState<any>({ system: '', time: '', dur: 1, controllers: 1, name: '', phone: '', paid: '' });

  useEffect(() => {
    if (sessionStorage.getItem(PIN_KEY) === 'yes') setUnlocked(true);
    const q = new URLSearchParams(window.location.search);
    if (q.get('system') || q.get('time')) setF((x: any) => ({ ...x, system: q.get('system') || '', time: q.get('time') || '', dur: Number(q.get('dur') || 1) }));
    const t = setInterval(() => setNow(nowMinutes()), 30000);
    return () => clearInterval(t);
  }, []);

  const load = async () => {
    const [b, s] = await Promise.all([fetchAll('bookings'), fetchAll('sales')]);
    setBookings(b); setSales(s);
  };
  useEffect(() => { if (unlocked) load(); }, [unlocked]);

  const unlock = async (e: any) => {
    e.preventDefault();
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin));
    const hex = Array.from(new Uint8Array(buf)).map((x) => x.toString(16).padStart(2, '0')).join('');
    if (hex === PIN_HASH) { sessionStorage.setItem(PIN_KEY, 'yes'); setUnlocked(true); } else alert('Wrong password');
  };

  const isToday = day === IST.format(new Date());
  const floorById = useMemo(() => { const m: Record<string, any> = {}; sales.forEach((s) => { m[String(s.id)] = s; }); return m; }, [sales]);
  const dayList = useMemo(() => bookings.filter((b) => String(b.booking_date).slice(0, 10) === day)
    .sort((a, b) => (parseTime(a.start_time) || 0) - (parseTime(b.start_time) || 0)), [bookings, day]);
  const daySales = useMemo(() => sales.filter((s) => String(s.date || '').slice(0, 10) === day && ['Active', 'Reserved'].includes(String(s.status))), [sales, day]);
  const busyList: Busy[] = useMemo(() => busyForDay(day, daySales, bookings), [day, daySales, bookings]);
  const activeOn = (sys: string, except?: any) => daySales.find((s) => s.system === sys && s.status === 'Active' && String(s.id) !== String(except));

  const stateOf = (b: any) => {
    if (b.status === 'Cancelled') return 'Cancelled';
    if (b.status === 'No-Show') return 'Did not come';
    if (b.status === 'Live') { const fs = floorById[String(b.floor_sale_id)]; if (!fs) return 'Booked'; return fs.status === 'Completed' ? 'Finished' : 'On floor'; }
    return 'Booked';
  };

  // New booking: live answer
  const w = f.time ? windowOf(f.time, Number(f.dur)) : null;
  const hitsFor = (sys: string) => (w ? clashesOn(sys, w, busyList) : []);
  const price = w && f.system ? priceFor(f.system, Number(f.dur), isPS(f.system) ? Number(f.controllers) - 1 : 0) : 0;
  const alt = w && f.system && hitsFor(f.system).length ? suggestFree(w, busyList, f.system.startsWith('PS') ? 'PS' : f.system.startsWith('PC') ? 'PC' : 'SIM').filter((s) => s !== f.system) : [];

  const save = async () => {
    if (busy) return;
    if (!f.system) return alert('Pick a system.');
    if (!w) return alert('Type the start time.');
    if (!f.name.trim()) return alert('Type the name.');
    const hits = hitsFor(f.system);
    if (hits.length && !window.confirm(`${f.system} is booked then by ${hits[0].label}. Book anyway?`)) return;
    setBusy(true);
    const res: any = await supabase.from('bookings').insert([{
      customer_name: f.name.trim(), phone_number: f.phone.trim() || null, system_id: f.system,
      booking_date: day, start_time: formatTime(w.start), duration: Number(f.dur), status: 'Booked',
      controllers: isPS(f.system) ? Number(f.controllers) : 1,
      paid_amount: Number(f.paid) || 0, paid_method: Number(f.paid) > 0 ? 'Cash' : null,
    }]);
    setBusy(false);
    if (res && res.error) return alert('Could not save: ' + res.error.message);
    setF({ system: '', time: '', dur: 1, controllers: 1, name: '', phone: '', paid: '' });
    setTab('list'); load();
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

  const move = async (b: any, sys: string) => {
    if (sys === b.system_id) return;
    const st = stateOf(b);
    if (st === 'On floor') { if (activeOn(sys, floorById[String(b.floor_sale_id)]?.id)) return alert(`${sys} is in use right now.`); }
    await supabase.from('bookings').update({ system_id: sys }).eq('id', b.id);
    if (st === 'On floor' && floorById[String(b.floor_sale_id)]) await supabase.from('sales').update({ system: sys }).eq('id', floorById[String(b.floor_sale_id)].id);
    load();
  };

  if (!unlocked) {
    return (
      <div className="h-[100dvh] bg-[#05070A] text-white flex items-center justify-center p-4">
        <form onSubmit={unlock} className={`${box} p-6 w-full max-w-sm text-center`}>
          <h1 className="text-2xl font-black mb-4">Bookings</h1>
          <input type="password" placeholder="Password" className={`${field} text-center mb-3`} value={pin} onChange={(e: any) => setPin(e.target.value)} />
          <button type="submit" className="w-full bg-[#00D0FF] text-black py-3 rounded-xl font-black">Open</button>
        </form>
      </div>
    );
  }

  const PER = 4;
  const pageItems = dayList.slice(page * PER, page * PER + PER);
  const pages = Math.max(1, Math.ceil(dayList.length / PER));

  return (
    <div className="h-[100dvh] overflow-hidden bg-[#05070A] text-white flex flex-col p-3 gap-3">
      {/* top bar */}
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex gap-1">
          <button onClick={() => setTab('new')} className={`px-3 py-2 rounded-lg text-sm font-black ${tab === 'new' ? 'bg-[#00D0FF] text-black' : 'bg-[#121824] text-gray-300'}`}>New booking</button>
          <button onClick={() => setTab('list')} className={`px-3 py-2 rounded-lg text-sm font-black ${tab === 'list' ? 'bg-[#00D0FF] text-black' : 'bg-[#121824] text-gray-300'}`}>Today ({dayList.length})</button>
        </div>
        <div className="flex gap-1 items-center">
          <button onClick={() => { setDay(IST.format(new Date())); setPage(0); }} className={`px-2 py-2 rounded-lg text-xs font-black ${isToday ? 'text-[#00D0FF]' : 'text-gray-400'}`}>Today</button>
          <button onClick={() => { setDay(IST.format(new Date(Date.now() + 86400000))); setPage(0); }} className="px-2 py-2 rounded-lg text-xs font-black text-gray-400">Tomorrow</button>
          <a href="/" className="px-2 py-2 text-xs font-black text-gray-400">Floor</a>
        </div>
      </div>

      {tab === 'new' && (
        <div className={`${box} flex-1 min-h-0 p-3 flex flex-col gap-3`}>
          <div className="grid grid-cols-3 gap-2 shrink-0">
            {SYSTEM_LIST.map((s) => {
              const bad = w ? hitsFor(s).length > 0 : false;
              return (
                <button key={s} onClick={() => setF({ ...f, system: s })} className={`${pick(f.system === s)} py-2.5`}>
                  <div>{s}</div>
                  {w && <div className={`text-[10px] ${bad ? 'text-orange-300' : 'text-emerald-400'}`}>{bad ? 'Busy' : 'Free'}</div>}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-2 shrink-0">
            <input type="time" className={field} value={f.time} onChange={(e: any) => setF({ ...f, time: e.target.value })} />
            <div className="grid grid-cols-4 gap-1">
              {LENGTHS.map((l) => <button key={l.hrs} onClick={() => setF({ ...f, dur: l.hrs })} className={`${pick(Number(f.dur) === l.hrs)} py-2 text-xs`}>{l.t}</button>)}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 shrink-0">
            <div className={`${field} flex items-center justify-between ${isPS(f.system) ? '' : 'opacity-40'}`}>
              <span className="text-xs text-gray-400">Controllers</span>
              <div className="flex items-center gap-2">
                <button disabled={!isPS(f.system)} onClick={() => setF({ ...f, controllers: Math.max(1, f.controllers - 1) })} className="w-7 h-7 bg-[#1A2235] rounded-lg">−</button>
                <span className="font-black w-4 text-center">{f.controllers}</span>
                <button disabled={!isPS(f.system)} onClick={() => setF({ ...f, controllers: Math.min(4, f.controllers + 1) })} className="w-7 h-7 bg-[#1A2235] rounded-lg">+</button>
              </div>
            </div>
            <input type="number" placeholder="Paid now ₹" className={field} value={f.paid} onChange={(e: any) => setF({ ...f, paid: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-2 shrink-0">
            <input className={field} placeholder="Name" value={f.name} onChange={(e: any) => setF({ ...f, name: e.target.value })} />
            <input className={field} placeholder="Phone" inputMode="numeric" value={f.phone} onChange={(e: any) => setF({ ...f, phone: e.target.value })} />
          </div>

          <div className="shrink-0 min-h-[3.5rem] flex items-center">
            {!w || !f.system ? <p className="text-xs text-gray-500 font-bold">Pick a system and a time. The answer appears here.</p>
              : hitsFor(f.system).length === 0
                ? <p className="text-sm font-bold text-emerald-300">✓ {f.system} is free {formatTime(w.start)} – {formatTime(w.end)} · ₹{price}</p>
                : <div className="w-full bg-orange-500/15 border border-orange-500/40 rounded-xl p-2">
                    <p className="text-xs font-bold text-orange-200">✗ Busy then by {hitsFor(f.system)[0].label}.</p>
                    {alt.length > 0 && <div className="flex gap-2 mt-1">{alt.slice(0, 3).map((s) => <button key={s} onClick={() => setF({ ...f, system: s })} className="bg-emerald-500 text-black px-3 py-1 rounded-lg text-xs font-black">Use {s}</button>)}</div>}
                  </div>}
          </div>

          <button onClick={save} disabled={busy} className="shrink-0 w-full bg-[#00D0FF] text-black py-3.5 rounded-xl font-black text-base disabled:opacity-50">{busy ? 'Saving…' : `Save booking${price ? ` · ₹${price}` : ''}`}</button>
        </div>
      )}

      {tab === 'list' && (
        <div className={`${box} flex-1 min-h-0 p-3 flex flex-col gap-2`}>
          {dayList.length === 0 && <p className="text-gray-500 font-bold m-auto">No bookings for this day.</p>}
          {pageItems.map((b) => {
            const bw = windowOf(b.start_time, Number(b.duration || 1));
            const st = stateOf(b);
            const done = ['Finished', 'Did not come', 'Cancelled'].includes(st);
            return (
              <div key={b.id} className={`bg-[#0B0E14] border border-[#1E293B] rounded-xl p-2.5 ${done ? 'opacity-50' : ''}`}>
                <div className="flex justify-between items-start gap-2">
                  <div className="min-w-0">
                    <p className="font-black text-base">{bw ? `${formatTime(bw.start)} – ${formatTime(bw.end)}` : b.start_time}</p>
                    <p className="text-sm font-bold truncate">{b.system_id} · {b.customer_name}{isPS(b.system_id) && Number(b.controllers || 1) > 1 ? ` · ${b.controllers} controllers` : ''}</p>
                  </div>
                  <span className="text-[10px] font-black px-2 py-1 rounded-lg bg-[#121824] text-[#00D0FF] whitespace-nowrap">{st}</span>
                </div>
                {!done && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {st === 'Booked' && <button onClick={() => came(b)} className="bg-emerald-500 text-black px-3 py-1.5 rounded-lg text-xs font-black">Came</button>}
                    {st === 'Booked' && <button onClick={() => setStatus(b, 'No-Show')} className="bg-[#1A2235] px-3 py-1.5 rounded-lg text-xs font-black text-orange-300">Did not come</button>}
                    {st === 'Booked' && <button onClick={() => setStatus(b, 'Cancelled')} className="bg-[#1A2235] px-3 py-1.5 rounded-lg text-xs font-black text-red-300">Cancel</button>}
                    {st === 'On floor' && <button onClick={() => plusHour(b)} className="bg-[#1A2235] px-3 py-1.5 rounded-lg text-xs font-black">+1 hour</button>}
                    {st === 'On floor' && <button onClick={() => cancelLive(b)} className="bg-[#1A2235] px-3 py-1.5 rounded-lg text-xs font-black text-red-300">Cancel</button>}
                    {b.phone_number && <a href={`https://wa.me/${String(b.phone_number).replace(/\D/g, '').length === 10 ? '91' + String(b.phone_number).replace(/\D/g, '') : String(b.phone_number).replace(/\D/g, '')}?text=${encodeURIComponent(messageText(b))}`} target="_blank" rel="noreferrer" className="bg-[#25D366] text-black px-3 py-1.5 rounded-lg text-xs font-black">WhatsApp</a>}
                    {(st === 'Booked' || st === 'On floor') && <select value={b.system_id} onChange={(e: any) => move(b, e.target.value)} className="bg-[#1A2235] rounded-lg text-xs font-black px-2">{SYSTEM_LIST.map((s) => <option key={s} value={s}>{s}</option>)}</select>}
                  </div>
                )}
              </div>
            );
          })}
          {dayList.length > PER && (
            <div className="flex justify-between items-center shrink-0 pt-1">
              <button disabled={page === 0} onClick={() => setPage(page - 1)} className="px-4 py-2 rounded-lg bg-[#1A2235] font-black text-sm disabled:opacity-30">Previous</button>
              <span className="text-xs text-gray-500 font-bold">{page + 1} of {pages}</span>
              <button disabled={page >= pages - 1} onClick={() => setPage(page + 1)} className="px-4 py-2 rounded-lg bg-[#1A2235] font-black text-sm disabled:opacity-30">Next</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
