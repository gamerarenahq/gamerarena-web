'use client'

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { busyForDay, clashesOn, suggestFree, windowOf, formatTime, parseTime, SYSTEM_LIST, type Busy } from '../../lib/schedule';
import { Lock, Monitor, Package, BarChart3, Building2, X } from 'lucide-react';

// Same Vault PIN as the Master Vault
const PIN_HASH = '5649e4c3a5806740cc07eb9b5ef38e547122ef70ad2014b64ddc8ebd2539c4b0';
const IST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const DAY_START = 10 * 60;      // 10:00 AM
const DAY_END = 24 * 60;        // midnight
const CARD = 'bg-[#121824] border border-[#1E293B] rounded-3xl p-4 sm:p-6';
const inputCls = 'w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] outline-none font-bold [color-scheme:dark]';
const DURATIONS = [0.5, 1, 1.5, 2, 2.5, 3, 4];

async function fetchAll(table: string): Promise<any[]> {
  const rows: any[] = []; let start = 0;
  for (let g = 0; g < 50; g++) {
    const res: any = await supabase.from(table).select('*').range(start, start + 999);
    if (res.error || !res.data) break;
    rows.push(...res.data);
    if (res.data.length < 1000) break;
    start += 1000;
  }
  return rows;
}

function hourLabel(mins: number) { return formatTime(mins); }

export default function BookingsPage() {
  const [unlocked, setUnlocked] = useState(false);
  const [pin, setPin] = useState('');
  const [day, setDay] = useState(IST.format(new Date()));
  const [bookings, setBookings] = useState<any[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [form, setForm] = useState<any>({ name: '', phone: '', system: 'PS1', time: '', dur: 1, paid: '', method: 'Cash' });

  const load = async () => {
    const [b, s] = await Promise.all([fetchAll('bookings'), fetchAll('sales')]);
    setBookings(b);
    setSales(s.filter((x: any) => ['Active', 'Reserved'].includes(String(x.status || ''))));
  };
  useEffect(() => { if (unlocked) load(); }, [unlocked]);

  const handleLogin = async (e: any) => {
    e.preventDefault();
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin));
    const hex = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    if (hex === PIN_HASH) setUnlocked(true); else alert('Incorrect PIN');
  };

  const dayBookings = useMemo(() => bookings.filter((b: any) => String(b.booking_date || '').slice(0, 10) === day).sort((a: any, b: any) => (parseTime(a.start_time) || 0) - (parseTime(b.start_time) || 0)), [bookings, day]);
  const busyList: Busy[] = useMemo(() => busyForDay(day, sales, bookings), [day, sales, bookings]);

  // Clash check for the form, shown live while typing
  const proposed = form.time ? windowOf(form.time, Number(form.dur)) : null;
  const clashHits = proposed ? clashesOn(form.system, proposed, busyList) : [];
  const suggestions = proposed ? suggestFree(proposed, busyList, form.system.startsWith('PS') ? 'PS' : form.system.startsWith('PC') ? 'PC' : 'SIM') : [];

  const saveBooking = async () => {
    if (busy) return;
    if (!form.name.trim()) { setMsg({ ok: false, text: 'Please type the customer name.' }); return; }
    if (!proposed) { setMsg({ ok: false, text: 'Please pick a start time.' }); return; }
    if (clashHits.length > 0 && !window.confirm(`Overlaps ${clashHits.map((h) => `${h.label} ${formatTime(h.start)}–${formatTime(h.end)}`).join(', ')} on ${form.system}.\n\nSave anyway?`)) return;
    setBusy(true);
    const res: any = await supabase.from('bookings').insert([{
      customer_name: form.name.trim(), phone_number: form.phone.trim() || null, system_id: form.system,
      booking_date: day, start_time: formatTime(proposed.start), duration: Number(form.dur), status: 'Booked',
      paid_amount: Number(form.paid) || 0, paid_method: Number(form.paid) > 0 ? form.method : null,
    }]);
    setBusy(false);
    if (res && res.error) { setMsg({ ok: false, text: 'Not saved: ' + res.error.message }); return; }
    setMsg({ ok: true, text: 'Booking saved.' });
    setForm({ ...form, name: '', phone: '', time: '', paid: '' });
    load();
  };

  const setStatus = async (b: any, status: string) => {
    if (status === 'Cancelled' && !window.confirm(`Cancel ${b.customer_name}'s booking?`)) return;
    const res: any = await supabase.from('bookings').update({ status }).eq('id', b.id);
    if (res && res.error) { alert('Not saved: ' + res.error.message); return; }
    load();
  };

  if (!unlocked) {
    return (
      <div className="flex h-screen w-screen bg-[#05070A] text-white items-center justify-center p-4">
        <form onSubmit={handleLogin} className="bg-[#121824] p-6 sm:p-8 rounded-3xl border border-[#1E293B] w-full max-w-sm text-center">
          <div className="flex justify-center mb-6"><Lock size={40} className="text-[#00D0FF]" /></div>
          <h2 className="text-xl font-black mb-6">Bookings Access</h2>
          <input type="password" placeholder="Enter PIN" className="w-full bg-[#0B0E14] p-4 text-center rounded-xl border border-[#2D3748] outline-none font-bold tracking-widest mb-4" value={pin} onChange={(e: any) => setPin(e.target.value)} />
          <button type="submit" className="w-full bg-[#00D0FF] text-black py-4 rounded-xl font-black">Unlock</button>
        </form>
      </div>
    );
  }

  const span = DAY_END - DAY_START;
  const pct = (m: number) => ((m - DAY_START) / span) * 100;
  const hours = Array.from({ length: (DAY_END - DAY_START) / 60 + 1 }, (_, i) => DAY_START + i * 60);

  return (
    <div className="flex flex-col md:flex-row min-h-screen w-full bg-[#05070A] text-white font-sans">
      <div className="hidden md:flex w-16 bg-[#0B0E14] border-r border-[#1E293B] flex-col items-center py-4 gap-4">
        <a href="/" className="p-3 bg-[#1A2235] text-gray-400 hover:text-[#00D0FF] border border-[#2D3748] rounded-xl" title="Live Floor"><Monitor size={20} /></a>
        <a href="/vault/inventory" className="p-3 bg-[#1A2235] text-gray-400 hover:text-[#00D0FF] border border-[#2D3748] rounded-xl" title="Inventory"><Package size={20} /></a>
        <a href="/vault" className="p-3 bg-[#1A2235] text-gray-400 hover:text-orange-500 border border-[#2D3748] rounded-xl" title="Master Vault"><BarChart3 size={20} /></a>
        <a href="/vault/ledger" className="p-3 bg-[#1A2235] text-gray-400 hover:text-emerald-500 border border-[#2D3748] rounded-xl" title="Finance"><Building2 size={20} /></a>
        <div className="p-3 bg-[#00D0FF]/20 text-[#00D0FF] border border-[#00D0FF] rounded-xl" title="Bookings"><Lock size={20} /></div>
      </div>

      <div className="flex-1 min-w-0 p-4 sm:p-8 space-y-5">
        <div className="flex flex-col sm:flex-row justify-between sm:items-end gap-3">
          <div>
            <h1 className="text-2xl sm:text-3xl font-black">Today's <span className="text-[#00D0FF]">Bookings</span></h1>
            <p className="text-[11px] text-gray-500 font-bold mt-1">Each system's timeline. Each booking keeps a 10-minute buffer after it ends.</p>
          </div>
          <input type="date" value={day} onChange={(e: any) => setDay(e.target.value)} className="bg-[#121824] text-sm font-bold p-2.5 rounded-xl border border-[#1E293B] outline-none [color-scheme:dark]" />
        </div>

        {/* TIMELINE */}
        <div className={CARD}>
          <div className="overflow-x-auto">
            <div className="min-w-[760px]">
              <div className="flex ml-16 text-[9px] text-gray-500 font-black">
                {hours.map((h) => <div key={h} className="flex-1 border-l border-[#1E293B] pl-1">{hourLabel(h).replace(':00', '')}</div>)}
              </div>
              {SYSTEM_LIST.map((sys) => {
                const mine = busyList.filter((b) => b.system === sys);
                return (
                  <div key={sys} className="flex items-center h-12 border-t border-[#1E293B]">
                    <div className="w-16 shrink-0 text-xs font-black text-white">{sys}</div>
                    <div className="relative flex-1 h-9 bg-[#0B0E14] rounded-lg">
                      {mine.map((b, i) => {
                        const left = Math.max(0, pct(b.start));
                        const width = Math.max(1, Math.min(100, pct(b.end)) - left);
                        const isBooking = b.source === 'booking';
                        return (
                          <div key={i} title={`${b.label} ${formatTime(b.start)}–${formatTime(b.end)}`}
                            className={`absolute top-1 bottom-1 rounded-md px-1.5 text-[10px] font-black flex items-center overflow-hidden whitespace-nowrap ${isBooking ? 'bg-purple-500/40 border border-purple-400 text-purple-100' : 'bg-orange-500/30 border border-orange-400 text-orange-100'}`}
                            style={{ left: `${left}%`, width: `${width}%` }}>
                            {b.label}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              <div className="flex gap-4 ml-16 mt-3 text-[10px] font-bold text-gray-500">
                <span><span className="inline-block w-3 h-3 bg-purple-500/60 rounded mr-1" />Booking</span>
                <span><span className="inline-block w-3 h-3 bg-orange-500/60 rounded mr-1" />On the floor</span>
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {/* NEW BOOKING */}
          <div className={CARD}>
            <p className="text-[10px] text-gray-500 font-black uppercase tracking-widest mb-3">New booking</p>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Customer name</label><input className={inputCls} value={form.name} onChange={(e: any) => setForm({ ...form, name: e.target.value })} /></div>
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Phone</label><input className={inputCls} value={form.phone} onChange={(e: any) => setForm({ ...form, phone: e.target.value })} /></div>
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">System</label>
                <select className={inputCls} value={form.system} onChange={(e: any) => setForm({ ...form, system: e.target.value })}>{SYSTEM_LIST.map((s) => <option key={s}>{s}</option>)}</select></div>
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Start time</label><input type="time" className={inputCls} value={form.time} onChange={(e: any) => setForm({ ...form, time: e.target.value })} /></div>
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Length</label>
                <select className={inputCls} value={form.dur} onChange={(e: any) => setForm({ ...form, dur: Number(e.target.value) })}>{DURATIONS.map((h) => <option key={h} value={h}>{h} hr</option>)}</select></div>
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Advance paid (₹)</label><input type="number" className={inputCls} value={form.paid} onChange={(e: any) => setForm({ ...form, paid: e.target.value })} />
                {Number(form.paid) > 0 && <select className={`${inputCls} mt-2`} value={form.method} onChange={(e: any) => setForm({ ...form, method: e.target.value })}><option>Cash</option><option>UPI</option></select>}</div>
            </div>
            {proposed && clashHits.length > 0 && (
              <div className="mt-3 bg-orange-500/10 border border-orange-500/40 text-orange-300 text-xs font-bold p-3 rounded-xl">
                ⚠ Overlaps {clashHits.map((h) => `${h.label} ${formatTime(h.start)}–${formatTime(h.end)}`).join(', ')} on {form.system}.
                {suggestions.length > 0 ? ` Free at this time: ${suggestions.join(', ')}.` : ' No system is free at this time.'} You can still save.
              </div>
            )}
            {proposed && clashHits.length === 0 && <div className="mt-3 text-xs font-bold text-emerald-400">✓ {form.system} is free {formatTime(proposed.start)}–{formatTime(proposed.end)}</div>}
            <div className="flex items-center gap-3 mt-4">
              <button onClick={saveBooking} disabled={busy} className="bg-[#00D0FF] text-black px-5 py-3 rounded-xl text-sm font-black disabled:opacity-50">{busy ? 'Saving...' : 'Save booking'}</button>
              {msg && <span className={`text-xs font-bold ${msg.ok ? 'text-emerald-400' : 'text-red-300'}`}>{msg.text}</span>}
            </div>
          </div>

          {/* DAY LIST */}
          <div className={CARD}>
            <p className="text-[10px] text-gray-500 font-black uppercase tracking-widest mb-3">Bookings on this day ({dayBookings.length})</p>
            {dayBookings.length === 0 && <p className="text-sm text-gray-500 font-bold">No bookings for this day.</p>}
            <div className="space-y-2">
              {dayBookings.map((b: any) => {
                const w = windowOf(b.start_time, Number(b.duration || 1));
                return (
                  <div key={b.id} className="flex flex-wrap justify-between items-center gap-2 bg-[#0B0E14] border border-[#1E293B] rounded-xl px-3 py-2 text-xs font-bold">
                    <div>
                      <div className="text-white">{w ? `${formatTime(w.start)} – ${formatTime(w.end)}` : b.start_time} · {b.system_id} · {b.customer_name}</div>
                      <div className="text-gray-500 text-[10px]">{b.phone_number || 'no phone'} · {b.status}{Number(b.paid_amount) > 0 ? ` · paid ₹${b.paid_amount} ${b.paid_method || ''}` : ''}</div>
                    </div>
                    {b.status === 'Booked' && (
                      <div className="flex gap-1.5">
                        <button onClick={() => setStatus(b, 'Arrived')} className="text-[10px] font-black text-emerald-300 border border-emerald-500/40 px-2 py-1 rounded-lg">Arrived</button>
                        <button onClick={() => setStatus(b, 'No-Show')} className="text-[10px] font-black text-orange-300 border border-orange-500/40 px-2 py-1 rounded-lg">No-show</button>
                        <button onClick={() => setStatus(b, 'Cancelled')} className="text-[10px] font-black text-red-300 border border-red-500/40 px-2 py-1 rounded-lg">Cancel</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
