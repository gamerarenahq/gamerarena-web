'use client'

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { busyForDay, clashesOn, suggestFree, windowOf, formatTime, parseTime, SYSTEM_LIST, type Busy } from '../../lib/schedule';

// Same PIN as the live floor and inventory
const PIN_HASH = 'a36aef5a11c4073fbe60314fc9df530a9d5f986533594d1f5190742ff9e0e408';
const PIN_KEY = 'gr_pin_ok';
const IST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const LENGTHS = [{ hrs: 1, label: '1 hour' }, { hrs: 1.5, label: '1.5 hours' }, { hrs: 2, label: '2 hours' }, { hrs: 3, label: '3 hours' }];
const LATE_GRACE_MIN = 15;

const card = 'bg-[#121824] border border-[#1E293B] rounded-2xl p-4 sm:p-5';
const big = 'w-full bg-[#0B0E14] border border-[#2D3748] rounded-xl p-4 text-base font-bold text-white outline-none';

// Same pricing as the live floor
function priceFor(system: string, hrs: number, extra = 0): number {
  const full = Math.floor(hrs); const half = hrs % 1 !== 0 ? 1 : 0;
  if (system.startsWith('PC')) return full * 100 + half * 70;
  if (system.startsWith('SIM')) return full * 250 + half * 150;
  return full * (150 + extra * 100) + half * (100 + extra * 100);   // PS
}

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
function niceDate(d: string) {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
function messageText(b: any): string {
  const w = windowOf(b.start_time, Number(b.duration || 1));
  return `Hi ${b.customer_name}, your gaming slot at Gamerarena is booked.\n\n📅 ${niceDate(String(b.booking_date).slice(0, 10))}\n🕒 ${w ? formatTime(w.start) + ' to ' + formatTime(w.end) : b.start_time}\n🎮 ${b.system_id}\n\nPlease arrive 5 minutes early. See you at Gamerarena!`;
}
function whatsappLink(b: any): string {
  const digits = String(b.phone_number || '').replace(/\D/g, '');
  return `https://wa.me/${digits.length === 10 ? '91' + digits : digits}?text=${encodeURIComponent(messageText(b))}`;
}

export default function BookingsPage() {
  const [unlocked, setUnlocked] = useState(false);
  const [pin, setPin] = useState('');
  const [day, setDay] = useState(IST.format(new Date()));
  const [bookings, setBookings] = useState<any[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [now, setNow] = useState(nowMinutes());
  const [form, setForm] = useState<any>({ system: '', time: '', dur: 1, name: '', phone: '', paid: '' });

  useEffect(() => {
    if (sessionStorage.getItem(PIN_KEY) === 'yes') setUnlocked(true);
    const q = new URLSearchParams(window.location.search);
    if (q.get('system') || q.get('time')) {
      setForm((f: any) => ({ ...f, system: q.get('system') || '', time: q.get('time') || '', dur: Number(q.get('dur') || 1) }));
      setShowForm(true);
    }
    const t = setInterval(() => setNow(nowMinutes()), 30000);
    return () => clearInterval(t);
  }, []);

  const load = async () => {
    const [b, s] = await Promise.all([fetchAll('bookings'), fetchAll('sales')]);
    setBookings(b);
    setSales(s);
  };
  useEffect(() => { if (unlocked) load(); }, [unlocked]);

  const unlock = async (e: any) => {
    e.preventDefault();
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin));
    const hex = Array.from(new Uint8Array(buf)).map((x) => x.toString(16).padStart(2, '0')).join('');
    if (hex === PIN_HASH) { sessionStorage.setItem(PIN_KEY, 'yes'); setUnlocked(true); } else alert('Wrong PIN');
  };

  const isToday = day === IST.format(new Date());
  const floorById = useMemo(() => { const m: Record<string, any> = {}; sales.forEach((s) => { m[String(s.id)] = s; }); return m; }, [sales]);
  const dayBookings = useMemo(() => bookings
    .filter((b) => String(b.booking_date).slice(0, 10) === day)
    .sort((a, b) => (parseTime(a.start_time) || 0) - (parseTime(b.start_time) || 0)), [bookings, day]);

  // What is each booking doing right now?
  const stateOf = (b: any): string => {
    if (b.status === 'Cancelled') return 'Cancelled';
    if (b.status === 'No-Show') return 'Did not come';
    if (b.status === 'Live') {
      const fs = floorById[String(b.floor_sale_id)];
      if (!fs) return 'Booked';                       // the floor session was removed
      return fs.status === 'Completed' ? 'Finished' : 'On floor';
    }
    return 'Booked';
  };
  const floorFor = (b: any) => floorById[String(b.floor_sale_id)];

  // Floor sessions for the day (for busy checks and the free list)
  const daySales = useMemo(() => sales.filter((s) => String(s.date || '').slice(0, 10) === day && ['Active', 'Reserved'].includes(String(s.status))), [sales, day]);
  const busyList: Busy[] = useMemo(() => busyForDay(day, daySales, bookings), [day, daySales, bookings]);
  const activeNow = (sys: string, exceptId?: any) => daySales.find((s) => s.system === sys && s.status === 'Active' && String(s.id) !== String(exceptId));
  const freeNow = isToday ? SYSTEM_LIST.filter((s) => !activeNow(s)) : [];

  // Dashboard counts
  const counts = useMemo(() => {
    const c = { upcoming: 0, onFloor: 0, finished: 0, didNotCome: 0, cancelled: 0, advance: 0 };
    dayBookings.forEach((b) => {
      const st = stateOf(b);
      if (st === 'Booked') { c.upcoming++; c.advance += Number(b.paid_amount || 0); }
      if (st === 'On floor') c.onFloor++;
      if (st === 'Finished') c.finished++;
      if (st === 'Did not come') c.didNotCome++;
      if (st === 'Cancelled') c.cancelled++;
    });
    return c;
  }, [dayBookings, floorById]);

  // Needs attention
  const attention = useMemo(() => {
    const out: { b: any; text: string }[] = [];
    if (!isToday) return out;
    dayBookings.forEach((b) => {
      const st = stateOf(b);
      const w = windowOf(b.start_time, Number(b.duration || 1));
      if (!w) return;
      if (st === 'Booked' && now > w.start + LATE_GRACE_MIN) {
        const occupier = activeNow(b.system_id);
        if (occupier) out.push({ b, text: `${b.customer_name} was due at ${formatTime(w.start)}. ${b.system_id} is being used by ${occupier.customer} now. Did ${b.customer_name} come and sit somewhere else?` });
        else out.push({ b, text: `${b.customer_name} was due at ${formatTime(w.start)} and has not arrived yet.` });
      }
      if (st === 'On floor' && now > w.end) {
        out.push({ b, text: `${b.customer_name} is still on ${b.system_id} after the booked time ended at ${formatTime(w.end)}.` });
      }
    });
    return out;
  }, [dayBookings, floorById, daySales, now, isToday]);

  // ---------- actions ----------
  const save = async () => {
    if (busy) return;
    const w = form.time ? windowOf(form.time, Number(form.dur)) : null;
    if (!form.system) return alert('Please pick a system.');
    if (!w) return alert('Please type the start time.');
    if (!form.name.trim()) return alert('Please type the name.');
    const hits = clashesOn(form.system, w, busyList);
    if (hits.length && !window.confirm(`${form.system} is already booked at this time by ${hits[0].label}.\n\nBook it anyway?`)) return;
    setBusy(true);
    const res: any = await supabase.from('bookings').insert([{
      customer_name: form.name.trim(), phone_number: form.phone.trim() || null, system_id: form.system,
      booking_date: day, start_time: formatTime(w.start), duration: Number(form.dur), status: 'Booked',
      paid_amount: Number(form.paid) || 0, paid_method: Number(form.paid) > 0 ? 'Cash' : null,
    }]);
    setBusy(false);
    if (res && res.error) return alert('Could not save: ' + res.error.message);
    setForm({ system: '', time: '', dur: 1, name: '', phone: '', paid: '' });
    setShowForm(false); load();
  };

  // Came: start the session on the live floor, the same way the floor does it
  const startOnFloor = async (b: any) => {
    if (busy) return;
    const w = windowOf(b.start_time, Number(b.duration || 1));
    if (!w) return alert('The booking time is not readable.');
    const nowMin = nowMinutes();
    if (nowMin >= w.end) return alert(`This booking ended at ${formatTime(w.end)}. Move it to a later time, or cancel it.`);
    const occupier = activeNow(b.system_id);
    if (occupier) return alert(`${b.system_id} is in use right now by ${occupier.customer}.\n\nMove this booking to a free system, or wait.`);
    // Early arrival: full booked length. Late arrival: only the time left.
    const hrs = nowMin <= w.start ? Number(b.duration || 1) : Math.max(0.5, Math.round(((w.end - nowMin) / 60) * 2) / 2);
    const total = priceFor(b.system_id, hrs);
    const advance = Number(b.paid_amount || 0);
    setBusy(true);
    const ins: any = await supabase.from('sales').insert([{
      customer: b.customer_name, system: b.system_id, duration: hrs, total, status: 'Active',
      entry_time: formatTime(nowMin), date: day, fnb_total: 0, fnb_items: '', method: 'Pending',
      ...(advance > 0 ? (b.paid_method === 'UPI' ? { paid_upi: advance } : { paid_cash: advance }) : {}),
    }]).select('id');
    if (ins && ins.error) { setBusy(false); return alert('Could not start the session on the floor: ' + ins.error.message); }
    const newId = ins && ins.data && ins.data[0] ? ins.data[0].id : null;
    const up: any = await supabase.from('bookings').update({ status: 'Live', floor_sale_id: newId }).eq('id', b.id);
    setBusy(false);
    if (up && up.error) alert('Session started, but the booking could not be linked: ' + up.error.message);
    load();
  };

  const setStatus = async (b: any, status: string) => {
    if (!window.confirm(`${status === 'No-Show' ? 'Mark as did not come' : 'Cancel'} for ${b.customer_name}?`)) return;
    const res: any = await supabase.from('bookings').update({ status }).eq('id', b.id);
    if (res && res.error) return alert('Could not update: ' + res.error.message);
    load();
  };

  // Cancel a booking that is already on the floor: only if no money is on that session yet
  const cancelOnFloor = async (b: any) => {
    const fs = floorFor(b);
    if (fs && (Number(fs.fnb_total || 0) > 0 || Number(fs.paid_cash || 0) + Number(fs.paid_upi || 0) > 0)) {
      return alert('This session already has money on it. End it on the floor first, then the booking will show as Finished.');
    }
    if (!window.confirm(`Cancel ${b.customer_name}'s booking and take them off ${b.system_id} on the floor?`)) return;
    setBusy(true);
    if (fs) await supabase.from('sales').delete().eq('id', fs.id);
    await supabase.from('bookings').update({ status: 'Cancelled', floor_sale_id: null }).eq('id', b.id);
    setBusy(false); load();
  };

  // Move to another system (also moves the live session if it is already on the floor)
  const moveTo = async (b: any, sys: string) => {
    if (sys === b.system_id) return;
    const w = windowOf(b.start_time, Number(b.duration || 1));
    const st = stateOf(b);
    if (st === 'On floor') {
      if (activeNow(sys, floorFor(b)?.id)) return alert(`${sys} is in use right now. Pick another system.`);
    } else if (w) {
      const others = busyList.filter((x) => !(x.source === 'booking' && x.label === b.customer_name));
      const hits = clashesOn(sys, w, others);
      if (hits.length && !window.confirm(`${sys} is already booked then by ${hits[0].label}.\n\nMove ${b.customer_name} there anyway?`)) return;
    }
    setBusy(true);
    await supabase.from('bookings').update({ system_id: sys }).eq('id', b.id);
    if (st === 'On floor' && floorFor(b)) await supabase.from('sales').update({ system: sys }).eq('id', floorFor(b).id);
    setBusy(false); load();
  };

  // +1 hour: on a live session, the price is updated too
  const addHour = async (b: any) => {
    const newDur = Number(b.duration || 1) + 1;
    await supabase.from('bookings').update({ duration: newDur }).eq('id', b.id);
    const fs = floorFor(b);
    if (fs && stateOf(b) === 'On floor') {
      const oldDur = Number(fs.duration || 1);
      const newTotal = Number(fs.total || 0) + priceFor(b.system_id, newDur) - priceFor(b.system_id, oldDur);
      await supabase.from('sales').update({ duration: oldDur + 1, total: newTotal }).eq('id', fs.id);
    }
    load();
  };

  if (!unlocked) {
    return (
      <div className="min-h-screen bg-[#05070A] text-white flex items-center justify-center p-4">
        <form onSubmit={unlock} className={`${card} w-full max-w-sm text-center`}>
          <h1 className="text-2xl font-black mb-5">Bookings</h1>
          <input type="password" inputMode="numeric" placeholder="Enter PIN" className={`${big} text-center tracking-widest mb-4`} value={pin} onChange={(e: any) => setPin(e.target.value)} />
          <button type="submit" className="w-full bg-[#00D0FF] text-black py-4 rounded-xl font-black text-lg">Open</button>
        </form>
      </div>
    );
  }

  const w = form.time ? windowOf(form.time, Number(form.dur)) : null;
  const hitsFor = (sys: string) => (w ? clashesOn(sys, w, busyList) : []);
  const freeAlt = w && form.system && hitsFor(form.system).length > 0
    ? suggestFree(w, busyList, form.system.startsWith('PS') ? 'PS' : form.system.startsWith('PC') ? 'PC' : 'SIM').filter((s) => s !== form.system) : [];

  const pill = (t: string) => t === 'On floor' ? 'bg-emerald-500/20 text-emerald-300'
    : t === 'Finished' ? 'bg-gray-500/20 text-gray-300'
    : t === 'Did not come' ? 'bg-orange-500/20 text-orange-300'
    : t === 'Cancelled' ? 'bg-red-500/20 text-red-300' : 'bg-[#00D0FF]/15 text-[#00D0FF]';

  return (
    <div className="min-h-screen bg-[#05070A] text-white p-4 sm:p-8">
      <div className="max-w-2xl mx-auto space-y-5">

        <div className="flex items-center justify-between">
          <h1 className="text-3xl font-black">Bookings</h1>
          <a href="/" className="text-sm font-bold text-gray-400 hover:text-white">← Floor</a>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <button onClick={() => setDay(IST.format(new Date()))} className={`py-3 rounded-xl font-black ${isToday ? 'bg-[#00D0FF] text-black' : 'bg-[#121824] text-gray-300 border border-[#1E293B]'}`}>Today</button>
          <button onClick={() => setDay(IST.format(new Date(Date.now() + 86400000)))} className="py-3 rounded-xl font-black bg-[#121824] text-gray-300 border border-[#1E293B]">Tomorrow</button>
          <input type="date" value={day} onChange={(e: any) => setDay(e.target.value)} className="py-2 px-2 rounded-xl bg-[#121824] text-gray-300 border border-[#1E293B] font-bold [color-scheme:dark]" />
        </div>

        {/* DASHBOARD */}
        <div className="grid grid-cols-3 gap-2">
          {[
            { t: 'Coming', v: counts.upcoming, c: 'text-[#00D0FF]' },
            { t: 'On floor now', v: counts.onFloor, c: 'text-emerald-300' },
            { t: 'Finished', v: counts.finished, c: 'text-gray-200' },
            { t: 'Did not come', v: counts.didNotCome, c: 'text-orange-300' },
            { t: 'Cancelled', v: counts.cancelled, c: 'text-red-300' },
            { t: 'Advance held', v: `₹${counts.advance}`, c: 'text-white' },
          ].map((x) => (
            <div key={x.t} className={card}>
              <p className="text-[11px] text-gray-500 font-bold uppercase">{x.t}</p>
              <p className={`text-2xl font-black ${x.c}`}>{x.v}</p>
            </div>
          ))}
        </div>

        {isToday && (
          <div className={card}>
            <p className="text-sm font-bold text-gray-400 mb-2">Free right now</p>
            <div className="flex flex-wrap gap-2">
              {freeNow.length === 0 && <span className="text-gray-500 font-bold">No free systems right now</span>}
              {freeNow.map((s) => <span key={s} className="px-3 py-2 rounded-lg bg-emerald-500/15 text-emerald-300 font-black">{s}</span>)}
            </div>
          </div>
        )}

        {attention.length > 0 && (
          <div className="space-y-2">
            <p className="text-lg font-black text-orange-300">Needs your attention</p>
            {attention.map((a, i) => (
              <div key={i} className="bg-orange-500/10 border border-orange-500/40 rounded-2xl p-4">
                <p className="font-bold text-orange-100">{a.text}</p>
                <div className="flex flex-wrap gap-2 mt-3">
                  {stateOf(a.b) === 'Booked' && <button onClick={() => startOnFloor(a.b)} className="bg-emerald-500 text-black px-3 py-2 rounded-lg font-black">They came: start on floor</button>}
                  {stateOf(a.b) === 'Booked' && <button onClick={() => setStatus(a.b, 'No-Show')} className="bg-[#1A2235] px-3 py-2 rounded-lg font-black text-orange-300">Did not come</button>}
                  {stateOf(a.b) === 'Booked' && freeNow.filter((s) => s !== a.b.system_id).slice(0, 2).map((s) => <button key={s} onClick={() => moveTo(a.b, s)} className="bg-[#1A2235] px-3 py-2 rounded-lg font-black text-[#00D0FF]">Move to {s}</button>)}
                </div>
              </div>
            ))}
          </div>
        )}

        {!showForm && <button onClick={() => setShowForm(true)} className="w-full bg-[#00D0FF] text-black py-5 rounded-2xl font-black text-xl">+ New booking</button>}

        {showForm && (
          <div className={`${card} space-y-5`}>
            <div className="flex justify-between items-center">
              <h2 className="text-xl font-black">New booking</h2>
              <button onClick={() => setShowForm(false)} className="text-gray-400 font-bold">Close</button>
            </div>
            <div>
              <p className="font-black mb-2">1. Which system?</p>
              <div className="grid grid-cols-3 gap-2">
                {SYSTEM_LIST.map((s) => {
                  const bad = w ? hitsFor(s).length > 0 : false;
                  return (
                    <button key={s} onClick={() => setForm({ ...form, system: s })} className={`py-4 rounded-xl font-black border-2 ${form.system === s ? 'border-[#00D0FF] bg-[#00D0FF]/15' : 'border-[#2D3748] bg-[#0B0E14]'}`}>
                      <div className="text-lg">{s}</div>
                      {w && <div className={`text-[11px] mt-1 ${bad ? 'text-orange-300' : 'text-emerald-400'}`}>{bad ? 'Busy' : 'Free'}</div>}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <p className="font-black mb-2">2. What time?</p>
              <input type="time" step={1800} className={big} value={form.time} onChange={(e: any) => setForm({ ...form, time: e.target.value })} />
              <p className="text-xs text-gray-500 font-bold mt-2">Type the time. The answer below updates straight away.</p>
            </div>
            <div>
              <p className="font-black mb-2">3. How long?</p>
              <div className="grid grid-cols-2 gap-2">
                {LENGTHS.map((l) => (
                  <button key={l.hrs} onClick={() => setForm({ ...form, dur: l.hrs })} className={`py-3 rounded-xl font-black border-2 ${Number(form.dur) === l.hrs ? 'border-[#00D0FF] bg-[#00D0FF]/15' : 'border-[#2D3748] bg-[#0B0E14]'}`}>{l.label}</button>
                ))}
              </div>
            </div>
            {w && form.system && (hitsFor(form.system).length === 0
              ? <div className="bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-bold p-4 rounded-xl">✓ {form.system} is free from {formatTime(w.start)} to {formatTime(w.end)}.</div>
              : <div className="bg-orange-500/15 border border-orange-500/40 text-orange-200 font-bold p-4 rounded-xl space-y-3">
                  <p>✗ {form.system} is already booked then by {hitsFor(form.system)[0].label}.</p>
                  {freeAlt.length > 0 && <div className="flex flex-wrap gap-2">{freeAlt.map((s) => <button key={s} onClick={() => setForm({ ...form, system: s })} className="bg-emerald-500 text-black px-4 py-2 rounded-lg font-black">Use {s} instead</button>)}</div>}
                </div>)}
            <div>
              <p className="font-black mb-2">4. Who is it?</p>
              <div className="space-y-3">
                <input className={big} placeholder="Name" value={form.name} onChange={(e: any) => setForm({ ...form, name: e.target.value })} />
                <input className={big} placeholder="Phone number" inputMode="numeric" value={form.phone} onChange={(e: any) => setForm({ ...form, phone: e.target.value })} />
                <input className={big} placeholder="Paid now ₹ (optional)" inputMode="numeric" value={form.paid} onChange={(e: any) => setForm({ ...form, paid: e.target.value })} />
              </div>
            </div>
            <button onClick={save} disabled={busy} className="w-full bg-[#00D0FF] text-black py-5 rounded-2xl font-black text-xl disabled:opacity-50">{busy ? 'Saving...' : 'Save booking'}</button>
          </div>
        )}

        {/* DAY LIST */}
        <div className="space-y-3">
          <h2 className="text-lg font-black">{isToday ? 'Today' : niceDate(day)}</h2>
          {dayBookings.length === 0 && <p className="text-gray-500 font-bold">No bookings for this day.</p>}
          {dayBookings.map((b) => {
            const st = stateOf(b);
            const bw = windowOf(b.start_time, Number(b.duration || 1));
            const fs = floorFor(b);
            const done = ['Finished', 'Did not come', 'Cancelled'].includes(st);
            return (
              <div key={b.id} className={`${card} ${done ? 'opacity-60' : ''}`}>
                <div className="flex justify-between items-start gap-3">
                  <div>
                    <p className="text-2xl font-black">{bw ? `${formatTime(bw.start)} – ${formatTime(bw.end)}` : b.start_time}</p>
                    <p className="font-bold mt-1">{b.system_id} · {b.customer_name}</p>
                    <p className="text-sm text-gray-400">{b.phone_number || 'No phone'}{Number(b.paid_amount) > 0 ? ` · paid ₹${b.paid_amount}` : ''}</p>
                    {st === 'On floor' && fs && <p className="text-sm text-emerald-300 font-bold mt-1">On the floor since {fs.entry_time} · bill ₹{Number(fs.total || 0) + Number(fs.fnb_total || 0)}</p>}
                    {st === 'Finished' && fs && <p className="text-sm text-gray-300 font-bold mt-1">Finished · bill ₹{Number(fs.total || 0) + Number(fs.fnb_total || 0)}</p>}
                  </div>
                  <span className={`text-xs font-black px-2 py-1 rounded-lg whitespace-nowrap ${pill(st)}`}>{st}</span>
                </div>

                {!done && (
                  <div className="space-y-2 mt-4">
                    {st === 'Booked' && (
                      <>
                        <button onClick={() => startOnFloor(b)} disabled={busy} className="w-full bg-emerald-500 text-black py-4 rounded-xl font-black text-lg disabled:opacity-50">They came: start on floor</button>
                        <div className="grid grid-cols-2 gap-2">
                          <button onClick={() => setStatus(b, 'No-Show')} className="bg-[#1A2235] py-3 rounded-xl font-black text-orange-300">Did not come</button>
                          <button onClick={() => setStatus(b, 'Cancelled')} className="bg-[#1A2235] py-3 rounded-xl font-black text-red-300">Cancel</button>
                        </div>
                      </>
                    )}
                    {st === 'On floor' && (
                      <div className="grid grid-cols-2 gap-2">
                        <button onClick={() => addHour(b)} className="bg-[#1A2235] py-3 rounded-xl font-black text-gray-200">+1 hour</button>
                        <button onClick={() => cancelOnFloor(b)} className="bg-[#1A2235] py-3 rounded-xl font-black text-red-300">Cancel booking</button>
                      </div>
                    )}
                    {(st === 'Booked' || st === 'On floor') && (
                      <div className="flex flex-wrap gap-2">
                        <span className="text-xs text-gray-500 font-bold self-center">Move to:</span>
                        {SYSTEM_LIST.filter((s) => s !== b.system_id).map((s) => <button key={s} onClick={() => moveTo(b, s)} className="bg-[#0B0E14] border border-[#2D3748] px-3 py-2 rounded-lg text-xs font-black text-gray-300">{s}</button>)}
                      </div>
                    )}
                    {b.phone_number && (
                      <div className="grid grid-cols-2 gap-2">
                        <a href={whatsappLink(b)} target="_blank" rel="noreferrer" className="text-center bg-[#25D366] text-black py-3 rounded-xl font-black">Open WhatsApp</a>
                        <button onClick={async () => { try { await navigator.clipboard.writeText(messageText(b)); alert('Message copied. Paste it in WhatsApp.'); } catch (e) { alert(messageText(b)); } }} className="bg-[#1A2235] py-3 rounded-xl font-black text-[#00D0FF]">Copy message</button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
