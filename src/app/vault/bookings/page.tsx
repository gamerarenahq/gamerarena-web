'use client'

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { busyForDay, clashesOn, suggestFree, windowOf, formatTime, parseTime, SYSTEM_LIST, type Busy } from '../../lib/schedule';

// Same PIN as the live floor and inventory
const PIN_HASH = 'a36aef5a11c4073fbe60314fc9df530a9d5f986533594d1f5190742ff9e0e408';
const PIN_KEY = 'gr_pin_ok';
const IST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const LENGTHS: { hrs: number; label: string }[] = [{ hrs: 1, label: '1 hour' }, { hrs: 1.5, label: '1.5 hours' }, { hrs: 2, label: '2 hours' }, { hrs: 3, label: '3 hours' }];
const TIMES: string[] = [];
for (let m = 10 * 60; m <= 23 * 60 + 30; m += 30) TIMES.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);

const card = 'bg-[#121824] border border-[#1E293B] rounded-2xl p-4 sm:p-5';
const big = 'w-full bg-[#0B0E14] border border-[#2D3748] rounded-xl p-4 text-base font-bold text-white outline-none';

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

function niceDate(d: string) {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
function whatsappLink(b: any): string {
  const digits = String(b.phone_number || '').replace(/\D/g, '');
  const phone = digits.length === 10 ? '91' + digits : digits;
  const w = windowOf(b.start_time, Number(b.duration || 1));
  const text = `Hi ${b.customer_name}, your gaming slot at Gamerarena is booked.\n\n📅 ${niceDate(String(b.booking_date).slice(0, 10))}\n🕒 ${w ? formatTime(w.start) + ' to ' + formatTime(w.end) : b.start_time}\n🎮 ${b.system_id}\n\nPlease arrive 5 minutes early. See you at Gamerarena!`;
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

export default function BookingsPage() {
  const [unlocked, setUnlocked] = useState(false);
  const [pin, setPin] = useState('');
  const [day, setDay] = useState(IST.format(new Date()));
  const [bookings, setBookings] = useState<any[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ system: '', time: '', dur: 1, name: '', phone: '', paid: '' });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (sessionStorage.getItem(PIN_KEY) === 'yes') setUnlocked(true);
    // Opened from the floor's "Book" button: fill the form in
    const q = new URLSearchParams(window.location.search);
    if (q.get('system') || q.get('time')) {
      setForm((f: any) => ({ ...f, system: q.get('system') || '', time: q.get('time') || '', dur: Number(q.get('dur') || 1) }));
      setShowForm(true);
    }
  }, []);

  const load = async () => {
    const [b, s] = await Promise.all([fetchAll('bookings'), fetchAll('sales')]);
    setBookings(b);
    setSales(s.filter((x: any) => ['Active', 'Reserved'].includes(String(x.status || ''))));
  };
  useEffect(() => { if (unlocked) load(); }, [unlocked]);

  const unlock = async (e: any) => {
    e.preventDefault();
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin));
    const hex = Array.from(new Uint8Array(buf)).map((x) => x.toString(16).padStart(2, '0')).join('');
    if (hex === PIN_HASH) { sessionStorage.setItem(PIN_KEY, 'yes'); setUnlocked(true); }
    else alert('Wrong PIN');
  };

  const dayBookings = useMemo(() => bookings
    .filter((b) => String(b.booking_date).slice(0, 10) === day && b.status !== 'Cancelled')
    .sort((a, b) => (parseTime(a.start_time) || 0) - (parseTime(b.start_time) || 0)), [bookings, day]);
  const busyList: Busy[] = useMemo(() => busyForDay(day, sales, bookings), [day, sales, bookings]);

  // Plain-words answer for the chosen system and time
  const w = form.time ? windowOf(form.time, Number(form.dur)) : null;
  const hitsFor = (sys: string) => (w ? clashesOn(sys, w, busyList) : []);
  const freeAlt = w && form.system && hitsFor(form.system).length > 0 ? suggestFree(w, busyList, form.system.startsWith('PS') ? 'PS' : form.system.startsWith('PC') ? 'PC' : 'SIM').filter((s) => s !== form.system) : [];

  const save = async () => {
    if (busy) return;
    if (!form.system) return alert('Please pick a system.');
    if (!w) return alert('Please pick a time.');
    if (!form.name.trim()) return alert('Please type the name.');
    const hits = hitsFor(form.system);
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
    setShowForm(false);
    load();
  };

  const setStatus = async (b: any, status: string) => {
    if (status === 'Cancelled' && !window.confirm(`Cancel ${b.customer_name}'s booking?`)) return;
    const res: any = await supabase.from('bookings').update({ status }).eq('id', b.id);
    if (res && res.error) return alert('Could not update: ' + res.error.message);
    load();
  };
  const addHour = async (b: any) => {
    const res: any = await supabase.from('bookings').update({ duration: Number(b.duration || 1) + 1 }).eq('id', b.id);
    if (res && res.error) return alert('Could not update: ' + res.error.message);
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

  const totalHrs = dayBookings.reduce((s, b) => s + Number(b.duration || 0), 0);

  return (
    <div className="min-h-screen bg-[#05070A] text-white p-4 sm:p-8">
      <div className="max-w-2xl mx-auto space-y-5">

        <div className="flex items-center justify-between">
          <h1 className="text-3xl font-black">Bookings</h1>
          <a href="/" className="text-sm font-bold text-gray-400 hover:text-white">← Floor</a>
        </div>

        {/* Pick the day */}
        <div className="grid grid-cols-3 gap-2">
          <button onClick={() => setDay(IST.format(new Date()))} className={`py-3 rounded-xl font-black ${day === IST.format(new Date()) ? 'bg-[#00D0FF] text-black' : 'bg-[#121824] text-gray-300 border border-[#1E293B]'}`}>Today</button>
          <button onClick={() => { const t = new Date(Date.now() + 86400000); setDay(IST.format(t)); }} className="py-3 rounded-xl font-black bg-[#121824] text-gray-300 border border-[#1E293B]">Tomorrow</button>
          <input type="date" value={day} onChange={(e: any) => setDay(e.target.value)} className="py-2 px-2 rounded-xl bg-[#121824] text-gray-300 border border-[#1E293B] font-bold [color-scheme:dark]" />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className={card}><p className="text-xs text-gray-500 font-bold uppercase">Bookings</p><p className="text-3xl font-black">{dayBookings.length}</p><p className="text-xs text-gray-500">{totalHrs} hours booked</p></div>
          <div className={card}><p className="text-xs text-gray-500 font-bold uppercase">Systems</p><p className="text-3xl font-black">{SYSTEM_LIST.length}</p><p className="text-xs text-gray-500">PC1, PC2, SIM1, PS1, PS2, PS3</p></div>
        </div>

        {!showForm && (
          <button onClick={() => setShowForm(true)} className="w-full bg-[#00D0FF] text-black py-5 rounded-2xl font-black text-xl">+ New booking</button>
        )}

        {/* New booking: four simple steps */}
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
                  const hit = w ? hitsFor(s) : [];
                  const bad = hit.length > 0;
                  return (
                    <button key={s} onClick={() => setForm({ ...form, system: s })}
                      className={`py-4 rounded-xl font-black border-2 ${form.system === s ? 'border-[#00D0FF] bg-[#00D0FF]/15' : 'border-[#2D3748] bg-[#0B0E14]'}`}>
                      <div className="text-lg">{s}</div>
                      {w && <div className={`text-[11px] mt-1 ${bad ? 'text-orange-300' : 'text-emerald-400'}`}>{bad ? 'Busy' : 'Free'}</div>}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="font-black mb-2">2. What time?</p>
              <select className={big} value={form.time} onChange={(e: any) => setForm({ ...form, time: e.target.value })}>
                <option value="">Choose a time</option>
                {TIMES.map((t) => <option key={t} value={t}>{formatTime(parseTime(t) || 0)}</option>)}
              </select>
            </div>

            <div>
              <p className="font-black mb-2">3. How long?</p>
              <div className="grid grid-cols-2 gap-2">
                {LENGTHS.map((l) => (
                  <button key={l.hrs} onClick={() => setForm({ ...form, dur: l.hrs })}
                    className={`py-3 rounded-xl font-black border-2 ${Number(form.dur) === l.hrs ? 'border-[#00D0FF] bg-[#00D0FF]/15' : 'border-[#2D3748] bg-[#0B0E14]'}`}>{l.label}</button>
                ))}
              </div>
            </div>

            {/* Plain answer */}
            {w && form.system && (
              hitsFor(form.system).length === 0
                ? <div className="bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-bold p-4 rounded-xl">✓ {form.system} is free from {formatTime(w.start)} to {formatTime(w.end)}.</div>
                : <div className="bg-orange-500/15 border border-orange-500/40 text-orange-200 font-bold p-4 rounded-xl space-y-3">
                    <p>✗ {form.system} is already booked then by {hitsFor(form.system)[0].label}.</p>
                    {freeAlt.length > 0 && <div className="flex flex-wrap gap-2">{freeAlt.map((s) => <button key={s} onClick={() => setForm({ ...form, system: s })} className="bg-emerald-500 text-black px-4 py-2 rounded-lg font-black">Use {s} instead</button>)}</div>}
                  </div>
            )}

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

        {/* Day list */}
        <div className="space-y-3">
          <h2 className="text-lg font-black">{day === IST.format(new Date()) ? 'Today' : niceDate(day)}</h2>
          {dayBookings.length === 0 && <p className="text-gray-500 font-bold">No bookings yet.</p>}
          {dayBookings.map((b) => {
            const bw = windowOf(b.start_time, Number(b.duration || 1));
            const done = ['Arrived', 'No-Show'].includes(b.status);
            return (
              <div key={b.id} className={`${card} ${done ? 'opacity-60' : ''}`}>
                <div className="flex justify-between items-start gap-3">
                  <div>
                    <p className="text-2xl font-black">{bw ? `${formatTime(bw.start)} – ${formatTime(bw.end)}` : b.start_time}</p>
                    <p className="font-bold mt-1">{b.system_id} · {b.customer_name}</p>
                    <p className="text-sm text-gray-400">{b.phone_number || 'No phone'}{Number(b.paid_amount) > 0 ? ` · paid ₹${b.paid_amount}` : ''}</p>
                  </div>
                  <span className={`text-xs font-black px-2 py-1 rounded-lg ${b.status === 'Arrived' ? 'bg-emerald-500/20 text-emerald-300' : b.status === 'No-Show' ? 'bg-orange-500/20 text-orange-300' : 'bg-[#00D0FF]/15 text-[#00D0FF]'}`}>
                    {b.status === 'Arrived' ? 'Came' : b.status === 'No-Show' ? 'Did not come' : 'Booked'}
                  </span>
                </div>
                {!done && (
                  <div className="grid grid-cols-2 gap-2 mt-4">
                    {b.phone_number && <a href={whatsappLink(b)} target="_blank" rel="noreferrer" className="col-span-2 text-center bg-emerald-500 text-black py-3 rounded-xl font-black">Send WhatsApp</a>}
                    <button onClick={() => setStatus(b, 'Arrived')} className="bg-[#1A2235] py-3 rounded-xl font-black text-emerald-300">Came</button>
                    <button onClick={() => setStatus(b, 'No-Show')} className="bg-[#1A2235] py-3 rounded-xl font-black text-orange-300">Did not come</button>
                    <button onClick={() => addHour(b)} className="bg-[#1A2235] py-3 rounded-xl font-black text-gray-200">+1 hour</button>
                    <button onClick={() => setStatus(b, 'Cancelled')} className="bg-[#1A2235] py-3 rounded-xl font-black text-red-300">Cancel</button>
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
