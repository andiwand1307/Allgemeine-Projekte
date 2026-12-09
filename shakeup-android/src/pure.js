/* Reine Funktionen (ohne DOM/BLE) – auch per Node testbar. */
// Maskenindex i (0..6) -> JS-Wochentag (0 = Sonntag). Hier umdrehbar, falls die Reihenfolge nicht stimmt.
export const DAY_ORDER = [0, 1, 2, 3, 4, 5, 6];
export const DAY_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];   // nach JS-Wochentag
export const DISPLAY_DAYS = [1, 2, 3, 4, 5, 6, 0];                      // Anzeige Montag zuerst
export const SLOT_COUNT = 64;
export const enc = new TextEncoder();
export const dec = new TextDecoder('utf-8');
export const pad = n => String(n).padStart(2, '0');
export const maskIndexOf = jsDay => DAY_ORDER.indexOf(jsDay);

export function maskFromDays(days) {
  const set = new Set(days);
  return DAY_ORDER.map(d => (set.has(d) ? 'Y' : 'N')).join('');
}
export function daysFromMask(mask) {
  return DAY_ORDER.filter((d, i) => mask[i] === 'Y');
}
export function maskLabel(mask) {
  const days = daysFromMask(mask).sort();
  const key = days.join('');
  if (key === '0123456') return 'Täglich';
  if (key === '12345') return 'Werktags';
  if (key === '06') return 'Wochenende';
  if (!days.length) return 'Kein Tag';
  return DISPLAY_DAYS.filter(d => days.includes(d)).map(d => DAY_SHORT[d]).join(' ');
}

export function parseAlarmList(text) {
  const out = [];
  const re = /Alarm(\d+)\s+(?:(\d{1,2}):(\d{1,2})\s+([YN]{7})\s+(Alarm_ON|Alarm_OFF)\s+(\d+)s|is\s+Null)/g;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    if (m[2] === undefined) out.push({ slot: +m[1], empty: true });
    else out.push({ slot: +m[1], empty: false, h: +m[2], m: +m[3], mask: m[4], on: m[5] === 'Alarm_ON', dur: +m[6] });
  }
  return out;
}

export function formatAlarmCommand(a) {
  return `set Alarm${a.slot} ${pad(a.h)}:${pad(a.m)} ${a.mask} ${a.on ? 'Alarm_ON' : 'Alarm_OFF'} ${a.dur}`;
}

export function formatClock(d) {
  return `${d.getFullYear()} ${pad(d.getMonth() + 1)} ${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${d.getDay()}`;
}

export function nextAlarm(alarms, now = new Date()) {
  let best = null;
  for (const a of alarms) {
    if (a.empty || !a.on) continue;
    for (let d = 0; d <= 7; d++) {
      const c = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, a.h, a.m, 0, 0);
      if (c <= now) continue;
      if (a.mask[maskIndexOf(c.getDay())] !== 'Y') continue;
      if (!best || c < best.when) best = { alarm: a, when: c, ms: c - now };
      break;
    }
  }
  return best;
}

export function formatRemaining(ms) {
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'in weniger als 1 Min';
  const days = Math.floor(min / 1440), hours = Math.floor((min % 1440) / 60), mins = min % 60;
  if (days) return `in ${days} ${days === 1 ? 'Tag' : 'Tagen'}${hours ? ` ${hours} Std` : ''}`;
  if (hours) return `in ${hours} Std ${mins} Min`;
  return `in ${mins} Min`;
}

export const hexOf = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join(' ');
export const asciiOf = u8 => Array.from(u8, b => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');


// 16-Bit-UUID -> volle 128-Bit-UUID (klein geschrieben), wie sie das native Plugin erwartet
// Achtung: Der Shake:Up meldet seine eigenen Dienste mit einer vom Bluetooth-Standard abweichenden Basis
// (…-0000-0010-8000-… statt …-0000-1000-8000-…), siehe nRF Connect. Darum diese Basis.
export const uuid128 = n => '0000' + n.toString(16).padStart(4, '0') + '-0000-0010-8000-00805f9b34fb';
