import assert from 'node:assert/strict';
import { parseAlarmList, formatAlarmCommand, formatClock, uuid128, maskFromDays, maskLabel } from '../src/pure.js';

const list = parseAlarmList('Alarm0 7:0 NYYYYYN  Alarm_ON 30s\n Alarm1 07:15 NYYYYYN  Alarm_OFF 60s\n Alarm2 is Null \n');
assert.deepEqual(list[0], { slot: 0, empty: false, h: 7, m: 0, mask: 'NYYYYYN', on: true, dur: 30 });
assert.equal(list[1].on, false);
assert.deepEqual(list[2], { slot: 2, empty: true });
assert.equal(formatAlarmCommand({ slot: 0, h: 6, m: 45, mask: 'NYYYYYY', on: true, dur: 30 }), 'set Alarm0 06:45 NYYYYYY Alarm_ON 30');
assert.equal(formatClock(new Date(2026, 11, 8, 23, 45, 6)), '2026 12 08 23:45:06 2');
assert.equal(uuid128(0x00ff), '000000ff-0000-0010-8000-00805f9b34fb');
assert.equal(uuid128(0xee08), '0000ee08-0000-0010-8000-00805f9b34fb');
assert.equal(maskLabel(maskFromDays([1, 2, 3, 4, 5])), 'Werktags');
console.log('pure.test.mjs: alle Prüfungen bestanden');
