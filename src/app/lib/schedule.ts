// =====================================================================
//  GAMERARENA SCHEDULE RULES (one place for every booking check)
//  - Systems: PC1, PC2, SIM1, PS1, PS2, PS3
//  - Times: "02:15 PM" style (same as the floor). Steps of 30 minutes.
//  - Buffer: a system stays busy 10 minutes after a booking ends.
//  - Clashes are WARNED, never blocked. The caller decides.
// =====================================================================

export const SYSTEM_LIST = ['PC1', 'PC2', 'SIM1', 'PS1', 'PS2', 'PS3'];
export const BUFFER_MIN = 10;
// Statuses that take up a system's time in the schedule
export const BOOKING_BUSY = ['Booked', 'Arrived'];
// Locked is not treated as busy until confirmed (see open question)
export const LOCKED_IS_BUSY = false;
// Floor entries that take up a system's time
export const FLOOR_BUSY = ['Reserved', 'Active'];

// "02:15 PM" -> minutes since midnight. Returns null if it can't be read.
export function parseTime(t: string): number | null {
  const m = String(t || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  const ap = (m[3] || '').toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

// Minutes since midnight -> "02:15 PM"
export function formatTime(mins: number): string {
  const h24 = Math.floor(mins / 60) % 24;
  const min = mins % 60;
  const ap = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(min).padStart(2, '0')} ${ap}`;
}

// Duration in hours (may be 0.5, 1, 1.5 ...) -> minutes
export function durationMinutes(hours: number): number {
  return Math.round(Number(hours || 0) * 60);
}

// The time a booking starts and ends, in minutes since midnight
export function windowOf(start: string, hours: number): { start: number; end: number } | null {
  const s = parseTime(start);
  if (s === null) return null;
  return { start: s, end: s + durationMinutes(hours) };
}

// Two bookings clash when there is less than BUFFER_MIN between them
// (the new booking must start at least BUFFER_MIN after the other one ends,
//  and the other one must start at least BUFFER_MIN after the new one ends).
export function clashes(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end + BUFFER_MIN && b.start < a.end + BUFFER_MIN;
}

export type Busy = { system: string; start: number; end: number; label: string; source: 'floor' | 'booking' };

// Builds the busy list for one day from floor entries and bookings.
// Pushed bookings are not included here: they already appear as floor entries,
// so counting them twice would create false clashes.
export function busyForDay(
  date: string,
  floor: any[],
  bookings: any[],
): Busy[] {
  const out: Busy[] = [];
  floor.forEach((s: any) => {
    if (String(s.date || '').slice(0, 10) !== date) return;
    if (!FLOOR_BUSY.includes(String(s.status || ''))) return;
    const w = windowOf(s.entry_time, Number(s.duration || 1));
    if (!w) return;
    out.push({ system: s.system, start: w.start, end: w.end, label: s.customer || 'Guest', source: 'floor' });
  });
  bookings.forEach((b: any) => {
    if (String(b.booking_date || '').slice(0, 10) !== date) return;
    const st = String(b.status || '');
    const busy = BOOKING_BUSY.includes(st) || (LOCKED_IS_BUSY && st === 'Locked');
    if (!busy) return;
    const w = windowOf(b.start_time, Number(b.duration || 1));
    if (!w) return;
    out.push({ system: b.system_id, start: w.start, end: w.end, label: b.customer_name || 'Booking', source: 'booking' });
  });
  return out;
}

// Which bookings clash with a proposed one on a given system
export function clashesOn(system: string, proposed: { start: number; end: number }, busy: Busy[]): Busy[] {
  return busy.filter((b) => b.system === system && clashes(proposed, b));
}

// Systems that are free for the proposed time, same console type first
export function suggestFree(
  proposed: { start: number; end: number },
  busy: Busy[],
  preferType: 'PS' | 'PC' | 'SIM' | null,
): string[] {
  const typeOf = (s: string) => (s.startsWith('PS') ? 'PS' : s.startsWith('PC') ? 'PC' : 'SIM');
  const free = SYSTEM_LIST.filter((s) => clashesOn(s, proposed, busy).length === 0);
  return free.sort((a, b) => {
    const pa = preferType && typeOf(a) === preferType ? 0 : 1;
    const pb = preferType && typeOf(b) === preferType ? 0 : 1;
    return pa - pb || SYSTEM_LIST.indexOf(a) - SYSTEM_LIST.indexOf(b);
  });
}

// Free time for one system, as a list of free windows (in minutes) between a day's start and end
export function freeWindows(system: string, busy: Busy[], dayStart = 10 * 60, dayEnd = 24 * 60): { start: number; end: number }[] {
  const mine = busy.filter((b) => b.system === system).sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  let cursor = dayStart;
  mine.forEach((b) => {
    const blockStart = b.start - BUFFER_MIN;
    if (blockStart > cursor) out.push({ start: cursor, end: blockStart });
    cursor = Math.max(cursor, b.end + BUFFER_MIN);
  });
  if (cursor < dayEnd) out.push({ start: cursor, end: dayEnd });
  return out;
}
