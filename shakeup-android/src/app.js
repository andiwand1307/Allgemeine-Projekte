import { Capacitor } from '@capacitor/core';
import { BleClient, BluetoothLe } from '@capacitor-community/bluetooth-le';
import { Preferences } from '@capacitor/preferences';
import { Browser } from '@capacitor/browser';
import {
  DAY_ORDER, DAY_SHORT, DISPLAY_DAYS, SLOT_COUNT, enc, dec, pad, maskIndexOf,
  maskFromDays, maskLabel, parseAlarmList, formatAlarmCommand, formatClock,
  nextAlarm, formatRemaining, hexOf, asciiOf, uuid128,
  parseFF09, parseFF04, strengthInvalid, parseVersionCode
} from './pure.js';

/* Version: wird beim Bauen per esbuild-define gesetzt (VERSION_CODE / VERSION_NAME), sonst „dev“ */
const APP_CODE = typeof __VERSION_CODE__ !== 'undefined' ? __VERSION_CODE__ : 0;
const APP_NAME = typeof __VERSION_NAME__ !== 'undefined' ? __VERSION_NAME__ : 'dev';
const REL_API = 'https://api.github.com/repos/andiwand1307/Allgemeine-Projekte/releases/tags/shakeup-latest';
const APK_URL = 'https://github.com/andiwand1307/Allgemeine-Projekte/releases/download/shakeup-latest/Shake-Up.apk';

(() => {
const NATIVE = !!(Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform());
window.__shakeup = { DAY_ORDER, parseAlarmList, formatAlarmCommand, formatClock, nextAlarm, formatRemaining, maskFromDays, maskLabel, hexOf, asciiOf, native: NATIVE };

/* ---------- Hilfsfunktionen ---------- */
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const BT_OK = NATIVE || (typeof navigator !== 'undefined' && !!navigator.bluetooth);

/* ---------- Log ---------- */
const logLines = [];
function addLog(dir, label, data) {
  let hex, asc;
  if (data instanceof Uint8Array) { hex = hexOf(data); asc = asciiOf(data); }
  else { asc = String(data); hex = hexOf(enc.encode(asc)); }
  const t = new Date();
  const ts = `${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}.${String(t.getMilliseconds()).padStart(3, '0')}`;
  logLines.push(`${ts} ${dir} ${label} [${hex}] "${asc.replace(/\n/g, '\\n')}"`);
  if (logLines.length > 400) logLines.shift();
  const box = $('log');
  if (box && $('tueftler').open) { box.textContent = logLines.join('\n'); box.scrollTop = box.scrollHeight; }
}

/* ---------- BLE-Schicht (echt) ---------- */
class RealLink {
  constructor(dev) {
    this.dev = dev; this.hooks = {}; this.cache = new Map();
    this.queue = Promise.resolve(); this.waiter = null; this.server = null; this.lastIo = 0; this.since = 0;
    dev.addEventListener('gattserverdisconnected', () => {
      this.cache.clear(); this.server = null;
      if (this.since) this.hooks.log && this.hooks.log('!', 'Trennung', describeDrop(this, null));
      this.since = 0;
      this.hooks.onDisconnect && this.hooks.onDisconnect();
    });
  }
  get name() { return this.dev.name || 'SHAKE:UP'; }
  static async choose() {
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: 'SHAKE' }], optionalServices: [uuid128(0x00ff), uuid128(0x00ee)] });
    return new RealLink(dev);
  }
  static async known() {
    if (!navigator.bluetooth || !navigator.bluetooth.getDevices) return [];
    const devs = await navigator.bluetooth.getDevices();
    return devs.filter(d => (d.name || '').toUpperCase().startsWith('SHAKE')).map(d => new RealLink(d));
  }
  enqueue(fn) { const run = this.queue.then(fn); this.queue = run.catch(() => {}); return run; }
  waitAdvert(ms) {
    if (!this.dev.watchAdvertisements) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const ac = new AbortController();
      const done = () => { clearTimeout(to); this.dev.removeEventListener('advertisementreceived', h); ac.abort(); };
      const h = () => { done(); resolve(); };
      const to = setTimeout(() => { done(); reject(new Error('timeout')); }, ms);
      this.dev.addEventListener('advertisementreceived', h);
      this.dev.watchAdvertisements({ signal: ac.signal }).catch(e => { done(); reject(e); });
    });
  }
  async connect() {
    this.cache.clear();
    this.server = await this.dev.gatt.connect();
    await this.subscribe(0x00ff, 0xff11, 'FF11', v => this.hooks.log('←', 'FF11 notify', v));
    await this.subscribe(0x00ee, 0xee08, 'EE08', v => this.onEE08(v));
    // Abbruch während der Abo-Phase: subscribe() schluckt Fehler -> sonst gälte die Verbindung als hergestellt
    if (!this.dev.gatt.connected) throw new Error('disconnected');
    this.since = this.lastIo = Date.now();
  }
  disconnect() { try { if (this.dev.gatt.connected) this.dev.gatt.disconnect(); } catch (e) { /* ignorieren */ } }
  async getChar(svc, ch) {
    const key = svc + ':' + ch;
    if (this.cache.has(key)) return this.cache.get(key);
    const s = await this.server.getPrimaryService(typeof svc === 'number' ? uuid128(svc) : svc);
    const c = await s.getCharacteristic(typeof ch === 'number' ? uuid128(ch) : ch);
    this.cache.set(key, c);
    return c;
  }
  async subscribe(svc, ch, label, fn) {
    try {
      const c = await this.getChar(svc, ch);
      // Chrome kann nach Reconnect dasselbe Characteristic-Objekt liefern -> alten Listener entfernen, sonst doppelte Notifies
      this.listeners = this.listeners || new Map();
      const old = this.listeners.get(label); if (old) old.c.removeEventListener('characteristicvaluechanged', old.h);
      const h = e => {
        const dv = e.target.value;
        this.lastIo = Date.now();
        fn(new Uint8Array(dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength)));
      };
      c.addEventListener('characteristicvaluechanged', h);
      this.listeners.set(label, { c, h });
      await c.startNotifications();
      this.hooks.log('·', label, 'notifications on');
    } catch (e) { this.hooks.log('!', label, 'subscribe failed: ' + e.message); }
  }
  async _read(svc, ch, label) {
    const c = await this.getChar(svc, ch);
    const dv = await c.readValue();
    const u8 = new Uint8Array(dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength));
    this.lastIo = Date.now();
    if (label) this.hooks.log('←', label, u8);
    return u8;
  }
  async _write(svc, ch, u8, label) {
    const c = await this.getChar(svc, ch);
    this.hooks.log('→', label, u8);
    // Original-App nutzt ausschließlich ATT Write Request (mit Antwort) – kein Fallback auf Write Command,
    // sonst könnten lange Befehle abgeschnitten beim Gerät landen.
    if (c.writeValueWithResponse) await c.writeValueWithResponse(u8); else await c.writeValue(u8);
    this.lastIo = Date.now();
  }
  read(svc, ch, label) { return this.enqueue(() => this._read(svc, ch, label)); }
  write(svc, ch, u8, label) { return this.enqueue(() => this._write(svc, ch, u8, label)); }
  onEE08(v) {
    this.hooks.log('←', 'EE08 notify', v);
    const w = this.waiter; if (!w) return;
    w.buf += dec.decode(v);
    clearTimeout(w.timer);
    w.timer = setTimeout(() => { clearTimeout(w.deadline); this.waiter = null; w.resolve(w.buf.trim()); }, 150);
  }
  // ---- Schnittstelle (identisch zu MockLink) ----
  // FF03 liefert 2 Bytes, z. B. 01 64 -> Prozent steht im zweiten Byte (0x64 = 100), wie im FF11-Frame ff 03 cd 01 64
  async readBattery() { const v = await this.read(0x00ff, 0xff03, 'FF03 Akku'); return v.length >= 2 ? v[1] : v[0]; }
  // Lebenszeichen: FF03 still lesen (ohne Log), damit der Wecker die Verbindung nicht wegen Leerlauf trennt
  async ping() { const v = await this.read(0x00ff, 0xff03, null); return v.length >= 2 ? v[1] : v[0]; }
  async readStrength() { return (await this.read(0x00ff, 0xff06, 'FF06 Stärke'))[0]; }
  writeStrength(v) { return this.write(0x00ff, 0xff06, new Uint8Array([v]), 'FF06 Stärke'); }
  vibrate(on) { return this.write(0x00ff, 0xff07, new Uint8Array([on ? 0xff : 0x00]), 'FF07 Test'); }
  readRaw(uuid16) { return this.read(0x00ff, uuid16, 'FF' + uuid16.toString(16).slice(-2).toUpperCase()); }
  readDeviceId() { return this.readRaw(0xff12); }
  async readAlarmChunk(i) { return dec.decode(await this.read(0x00ee, 0xee00 + i, 'EE0' + i + ' Wecker')); }
  writeClock(date) { return this.write(0x00ee, 0xee09, enc.encode(formatClock(date)), 'EE09 Uhr'); }
  sendCommand(text) {
    return this.enqueue(async () => {
      const w = { buf: '', timer: null, resolve: null, reject: null, deadline: null };
      const p = new Promise((res, rej) => { w.resolve = res; w.reject = rej; });
      w.deadline = setTimeout(() => { if (this.waiter === w) this.waiter = null; w.reject(new Error('timeout')); }, 10000);
      this.waiter = w;
      try { await this._write(0x00ee, 0xee08, enc.encode(text), 'EE08 Befehl'); }
      catch (e) { clearTimeout(w.deadline); clearTimeout(w.timer); this.waiter = null; throw e; }
      return p;
    });
  }
}

/* Trennungsgrund für das Log: GATT-Status (nur nativ), Leerlauf seit letzter Übertragung, Verbindungsdauer */
function describeDrop(link, info) {
  const now = Date.now(), sec = ms => (ms / 1000).toFixed(1).replace('.', ',') + ' s';
  const parts = [];
  if (info && typeof info.status === 'number' && info.status >= 0) parts.push(`Status ${info.status} (${info.statusName || '?'})`);
  else parts.push('Status unbekannt');
  if (link.lastIo) parts.push(`${sec(now - link.lastIo)} nach letzter Übertragung`);
  if (link.since) parts.push(`Verbindung bestand ${sec(now - link.since)}`);
  parts.push(document.hidden ? 'App im Hintergrund' : 'App im Vordergrund');
  return parts.join(' · ');
}

/* ---------- BLE-Schicht (nativ, Capacitor) ----------
   Gleiche Schnittstelle wie RealLink. Das Gerät ist bereits mit dem Handy gekoppelt (gebondet) –
   wir rufen bewusst KEIN createBond auf. Die gespeicherte Geräte-ID (MAC) erlaubt direktes Verbinden
   ohne Suche/Auswahldialog. Das Plugin fordert beim Verbinden selbst MTU 512 an (kein eigener Aufruf nötig). */
const SVC_FF = uuid128(0x00ff), SVC_EE = uuid128(0x00ee);
const KEY_DEV = 'shakeup.deviceId', KEY_NAME = 'shakeup.deviceName';
let bleReady = false;
const u8Of = dv => new Uint8Array(dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength));

class NativeLink {
  constructor(id, name) {
    this.id = id; this.devName = name || 'SHAKE:UP'; this.hooks = {}; this.queue = Promise.resolve();
    this.waiter = null; this.mtu = null; this.epoch = 0; this.up = false;
    this.lastIo = 0; this.since = 0; this.discSub = null;
  }
  get name() { return this.devName; }
  static async ready(askEnable) {
    if (!bleReady) { await BleClient.initialize({ androidNeverForLocation: true }); bleReady = true; }
    if (askEnable) {
      let on = true;
      try { on = await BleClient.isEnabled(); } catch (e) { /* ignorieren */ }
      if (!on) { try { await BleClient.requestEnable(); } catch (e) { throw new Error('Bluetooth ist ausgeschaltet.'); } }
    }
  }
  static async choose() {
    await NativeLink.ready(true);
    // 1. Das Gerät ist mit dem Handy gekoppelt: direkt aus der Kopplungsliste nehmen.
    //    Kein Scan nötig – funktioniert auch, wenn der Wecker gerade nicht sichtbar wirbt
    //    (z. B. weil HT-Connect noch verbunden ist).
    let dev = null;
    try {
      const bonded = await BleClient.getBondedDevices();
      dev = bonded.find(d => /shake/i.test(d.name || '')) || null;
    } catch (e) { /* ignorieren, Scan als Rückfall */ }
    // 2. Sonst: Suche ohne Namensfilter, damit der Wecker auch mit abweichendem Namen erscheint.
    if (!dev) dev = await BleClient.requestDevice({ optionalServices: [SVC_FF, SVC_EE] });
    await Preferences.set({ key: KEY_DEV, value: dev.deviceId });
    await Preferences.set({ key: KEY_NAME, value: dev.name || 'SHAKE:UP' });
    return new NativeLink(dev.deviceId, dev.name);
  }
  static async known() {
    const id = (await Preferences.get({ key: KEY_DEV })).value;
    if (!id) return [];
    const name = (await Preferences.get({ key: KEY_NAME })).value;
    return [new NativeLink(id, name)];
  }
  static async forget() { await Preferences.remove({ key: KEY_DEV }); await Preferences.remove({ key: KEY_NAME }); }
  enqueue(fn) { const run = this.queue.then(fn); this.queue = run.catch(() => {}); return run; }
  waitAdvert() { return Promise.resolve(); }   // nativ nicht nötig: direkt per gespeicherter ID verbinden
  async connect() {
    await NativeLink.ready(false);
    const ep = ++this.epoch; this.up = false;
    // Zusätzlicher Listener auf dasselbe Ereignis: liefert den GATT-Status der Trennung (gepatchtes Plugin, scripts/patch-ble.mjs)
    try { if (this.discSub) await this.discSub.remove(); } catch (e) { /* ignorieren */ }
    try {
      this.discSub = await BluetoothLe.addListener('disconnected|' + this.id, info => {
        if (this.since && this.hooks.log) this.hooks.log('!', 'Trennung', describeDrop(this, info));
        this.since = 0;
      });
    } catch (e) { this.discSub = null; }
    await BleClient.connect(this.id, () => {
      if (ep !== this.epoch || !this.up) return;   // alter oder noch laufender Verbindungsversuch: Fehler meldet connect() selbst
      this.up = false; this.epoch++;
      const w = this.waiter; if (w) { clearTimeout(w.deadline); clearTimeout(w.timer); this.waiter = null; w.reject(new Error('disconnected')); }
      this.hooks.onDisconnect && this.hooks.onDisconnect();
    }, { timeout: 15000 });
    this.up = true; this.since = this.lastIo = Date.now();
    try { this.mtu = await BleClient.getMtu(this.id); this.hooks.log('·', 'MTU', String(this.mtu)); } catch (e) { this.mtu = null; }
    await this.ensureServices(ep);
    await this.subscribe(SVC_FF, uuid128(0xff11), 'FF11', v => this.hooks.log('←', 'FF11 notify', v));
    await this.subscribe(SVC_EE, uuid128(0xee08), 'EE08', v => this.onEE08(v));
    // Abbruch während MTU/Abo-Phase: subscribe() schluckt Fehler -> sonst gälte die Verbindung als hergestellt
    if (ep !== this.epoch || !this.up) throw new Error('disconnected');
  }
  // Direkt nach dem Verbinden sind die Dienste des Weckers bei Android manchmal noch nicht bereit
  // („Characteristic not found“, wenige Sekunden später klappt alles). Darum warten und ggf. neu suchen.
  async ensureServices(ep) {
    for (let i = 0; i < 5; i++) {
      if (ep !== this.epoch || !this.up) throw new Error('disconnected');
      let ok = false;
      try {
        const svcs = await BleClient.getServices(this.id);
        const ids = svcs.map(s => String(s.uuid).toLowerCase());
        ok = ids.includes(SVC_FF) && svcs.find(s => String(s.uuid).toLowerCase() === SVC_FF).characteristics.length > 0 && ids.includes(SVC_EE);
        if (!ok) this.hooks.log('·', 'GATT', 'Dienste: ' + (ids.join(', ') || 'keine'));
      } catch (e) { this.hooks.log('!', 'GATT', String(e.message || e)); }
      if (ok) { if (i) this.hooks.log('·', 'GATT', 'Dienste bereit nach Versuch ' + (i + 1)); return; }
      if (i >= 1) { try { await BleClient.discoverServices(this.id); } catch (e) { /* ignorieren */ } }
      await sleep(700 * (i + 1));
    }
    this.hooks.log('!', 'GATT', 'Dienste nach 5 Versuchen nicht gefunden');
  }
  disconnect() { this.epoch++; this.up = false; BleClient.disconnect(this.id).catch(() => {}); }
  async subscribe(svc, ch, label, fn) {
    try {
      await BleClient.startNotifications(this.id, svc, ch, dv => { this.lastIo = Date.now(); fn(u8Of(dv)); });
      this.hooks.log('·', label, 'notifications on');
    } catch (e) { this.hooks.log('!', label, 'subscribe failed: ' + (e.message || e)); }
  }
  async _read(svc, ch, label) {
    const u8 = u8Of(await BleClient.read(this.id, svc, ch, { timeout: 8000 }));
    this.lastIo = Date.now();
    if (label) this.hooks.log('←', label, u8);
    return u8;
  }
  async _write(svc, ch, u8, label) {
    this.hooks.log('→', label, u8);
    // Immer ATT Write Request (mit Antwort), nie writeWithoutResponse – wie die Original-App.
    await BleClient.write(this.id, svc, ch, new DataView(u8.buffer, u8.byteOffset, u8.byteLength), { timeout: 8000 });
    this.lastIo = Date.now();
  }
  read(svc, ch, label) { return this.enqueue(() => this._read(svc, ch, label)); }
  write(svc, ch, u8, label) { return this.enqueue(() => this._write(svc, ch, u8, label)); }
  onEE08(v) {
    this.hooks.log('←', 'EE08 notify', v);
    const w = this.waiter; if (!w) return;
    w.buf += dec.decode(v);
    clearTimeout(w.timer);
    w.timer = setTimeout(() => { clearTimeout(w.deadline); this.waiter = null; w.resolve(w.buf.trim()); }, 150);
  }
  // ---- Schnittstelle (identisch zu RealLink/MockLink) ----
  async readBattery() { const v = await this.read(SVC_FF, uuid128(0xff03), 'FF03 Akku'); return v.length >= 2 ? v[1] : v[0]; }
  async ping() { const v = await this.read(SVC_FF, uuid128(0xff03), null); return v.length >= 2 ? v[1] : v[0]; }
  async readStrength() { return (await this.read(SVC_FF, uuid128(0xff06), 'FF06 Stärke'))[0]; }
  writeStrength(v) { return this.write(SVC_FF, uuid128(0xff06), new Uint8Array([v]), 'FF06 Stärke'); }
  vibrate(on) { return this.write(SVC_FF, uuid128(0xff07), new Uint8Array([on ? 0xff : 0x00]), 'FF07 Test'); }
  readRaw(uuid16) { return this.read(SVC_FF, uuid128(uuid16), 'FF' + uuid16.toString(16).slice(-2).toUpperCase()); }
  readDeviceId() { return this.readRaw(0xff12); }
  async readAlarmChunk(i) { return dec.decode(await this.read(SVC_EE, uuid128(0xee00 + i), 'EE0' + i + ' Wecker')); }
  writeClock(date) { return this.write(SVC_EE, uuid128(0xee09), enc.encode(formatClock(date)), 'EE09 Uhr'); }
  sendCommand(text) {
    return this.enqueue(async () => {
      const w = { buf: '', timer: null, resolve: null, reject: null, deadline: null };
      const p = new Promise((res, rej) => { w.resolve = res; w.reject = rej; });
      w.deadline = setTimeout(() => { if (this.waiter === w) this.waiter = null; w.reject(new Error('timeout')); }, 10000);
      this.waiter = w;   // Listener ist schon aktiv; Antwort kann vor Ende des Schreibens eintreffen
      try { await this._write(SVC_EE, uuid128(0xee08), enc.encode(text), 'EE08 Befehl'); }
      catch (e) { clearTimeout(w.deadline); clearTimeout(w.timer); this.waiter = null; throw e; }
      return p;
    });
  }
}
const Link = NATIVE ? NativeLink : RealLink;

/* ---------- Demo-Gerät (gleiche Schnittstelle) ---------- */
class MockLink {
  constructor() {
    this.hooks = {}; this.name = 'SHAKE:UP_DEMO';
    this.battery = 100; this.strength = 2; this.snoozeSec = 900;
    this.alarms = [
      { slot: 0, h: 7, m: 0, mask: 'NYYYYYN', on: true, dur: 30 },
      { slot: 1, h: 7, m: 15, mask: 'NYYYYYN', on: true, dur: 30 },
      { slot: 2, h: 23, m: 20, mask: 'YYYYYYY', on: true, dur: 30 }
    ];
  }
  async connect() { await sleep(600); this.hooks.log('←', 'FF11 notify', new Uint8Array([0xff, 0x03, 0xcd, 0x01, 0x64, 0x00, 0xed, 0xed])); }
  disconnect() {}
  async readBattery() { await sleep(60); return this.battery; }
  async ping() { await sleep(20); return this.battery; }
  async readStrength() { await sleep(60); return this.strength; }
  async writeStrength(v) { await sleep(80); this.strength = v; this.hooks.log('→', 'FF06 Stärke', new Uint8Array([v])); }
  async vibrate(on) { await sleep(50); this.hooks.log('→', 'FF07 Test', new Uint8Array([on ? 0xff : 0])); }
  async readRaw(u) {
    await sleep(60);
    let v;
    if (u === 0xff12) v = new Uint8Array([0xf2, 0x01, 0xe4, 0xb3, 0x23, 0xac, 0x3b, 0xe6, 0x10, 0x00]);
    else if (u === 0xff04) v = new Uint8Array([0x00, 0x00, 0x1e, 0x00, this.snoozeSec & 255, this.snoozeSec >> 8, 0x00, 0x00]);
    else if (u === 0xff09) { const n = new Date(); v = new Uint8Array([n.getFullYear() & 255, n.getFullYear() >> 8, n.getMonth() + 1, n.getDate(), n.getHours(), n.getMinutes(), n.getSeconds(), n.getDay()]); }
    else v = new Uint8Array([0x00]);
    this.hooks.log('←', 'FF' + u.toString(16).slice(-2).toUpperCase(), v); return v;
  }
  readDeviceId() { return this.readRaw(0xff12); }
  async readAlarmChunk(i) {
    await sleep(60);
    const parts = [];
    for (let s = i * 8; s < i * 8 + 8; s++) {
      const a = this.alarms.find(x => x.slot === s);
      parts.push(a ? `Alarm${s} ${a.h}:${a.m} ${a.mask}  ${a.on ? 'Alarm_ON' : 'Alarm_OFF'} ${a.dur}s` : `Alarm${s} is Null `);
    }
    const t = parts.join('\n '); this.hooks.log('←', 'EE0' + i + ' Wecker', t); return t;
  }
  async writeClock(d) { this.hooks.log('→', 'EE09 Uhr', formatClock(d)); }
  async sendCommand(text) {
    await sleep(250); this.hooks.log('→', 'EE08 Befehl', text);
    let r = 'error: unknown command', m;
    if ((m = /^set Alarm(\d+) (\d\d):(\d\d) ([YN]{7}) (Alarm_ON|Alarm_OFF) (\d+)$/.exec(text))) {
      const a = { slot: +m[1], h: +m[2], m: +m[3], mask: m[4], on: m[5] === 'Alarm_ON', dur: +m[6] };
      this.alarms = this.alarms.filter(x => x.slot !== a.slot).concat(a);
      r = `ok! AlarmList${Math.floor(a.slot / 8)} is set`;
    } else if ((m = /^set SnoozeInterval (\d+)$/.exec(text))) { this.snoozeSec = +m[1]; r = `ok! SnoozeInterval is set to ${m[1]} second`; }
    this.hooks.log('←', 'EE08 notify', r); return r;
  }
}

/* ---------- Zustand ---------- */
const S = {
  link: null, state: 'disconnected', demo: false, manual: false, tok: 0, retry: 0,
  alarms: [], battery: null, strength: null, deviceId: null, snooze: null, snoozeSrc: null, clockSync: null, devClock: null, tab: 'wecker', upd: { latest: null, checking: false, msg: '' },
  edit: null, saving: false, testTimer: null, testEnd: 0, poll: null, rt: null, unk: new Map(),
  alarmsAt: 0, alarmsKey: null, hiddenAt: 0
};
try { const v = parseInt(localStorage.getItem('shakeup.snooze'), 10); if (v > 0) { S.snooze = v; S.snoozeSrc = 'app'; } } catch (e) { /* ignorieren */ }
try { const t = localStorage.getItem('shakeup.tab'); if (t === 'wecker' || t === 'einst') S.tab = t; } catch (e) { /* ignorieren */ }
try { const v = parseInt(localStorage.getItem('shakeup.updLatest'), 10); if (v > 0) S.upd.latest = v; } catch (e) { /* ignorieren */ }
window.__shakeup.state = S;

/* ---------- Toast & Fehler ---------- */
let toastTimer = null;
function toast(msg, kind = 'ok', ms = 3800) {
  const t = $('toast'); t.innerHTML = `<div class="${kind === 'err' ? 'err' : ''}">${esc(msg)}</div>`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.innerHTML = ''; }, ms);
}
function friendly(e, what) {
  const n = (e && e.name) || '', m = (e && e.message) || String(e);
  if (n === 'NotFoundError' && /cancel|chosen|selected/i.test(m)) return 'Kein Gerät ausgewählt.';
  if (m === 'timeout') return 'Keine Antwort vom Gerät (Zeitüberschreitung).';
  if (NATIVE) {   // Meldungen des nativen Plugins
    if (/cancelled|canceled|No device found/i.test(m)) return 'Kein Gerät ausgewählt.';
    if (/time ?out/i.test(m)) return 'Keine Antwort vom Gerät (Zeitüberschreitung).';
    if (/Bluetooth ist ausgeschaltet|not enabled/i.test(m)) return 'Bluetooth ist ausgeschaltet.';
    if (/permission|denied/i.test(m)) return 'Bluetooth ist nicht erlaubt. Bitte Berechtigung in den Android-Einstellungen prüfen.';
    if (/connect|disconnect|not connected/i.test(m)) return 'Verbindung unterbrochen. Bitte erneut verbinden.';
  }
  if (n === 'NetworkError' || /disconnected|GATT/i.test(m)) return 'Verbindung unterbrochen. Bitte erneut verbinden.';
  if (n === 'SecurityError' || n === 'NotAllowedError') return 'Bluetooth ist nicht erlaubt. Bitte Berechtigung prüfen.';
  return `${what}: ${m}`;
}
function needConn() { if (S.state !== 'connected') { toast('Nicht verbunden. Tippe auf Verbinden.', 'err'); return false; } return true; }
async function guard(what, fn) {
  try { return await fn(); } catch (e) { toast(friendly(e, what), 'err', 5000); addLog('!', what, String(e && e.message || e)); return undefined; }
}

/* ---------- Verbindung ---------- */
function setState(s) { S.state = s; render(); }

async function connectWith(link, opts = {}) {
  const tok = ++S.tok;
  S.link = link; link.hooks = { log: addLog, onDisconnect: onLinkDisconnect };
  setState('connecting');
  try {
    if (opts.wait) { try { await link.waitAdvert(8000); } catch (e) { /* trotzdem versuchen */ } }
    await link.connect();
  } catch (e) {
    if (tok !== S.tok) return false;
    addLog('!', 'Verbinden', String((e && e.message) || e));
    setState('disconnected');
    if (!opts.silent) toast(friendly(e, 'Verbindung fehlgeschlagen') + ' Tippe erneut auf Verbinden.', 'err', 6000);
    if (!S.demo && !NATIVE) { S.dropLink = true; }   // nativ: gespeicherte Geräte-ID behalten
    return false;
  }
  if (tok !== S.tok) { link.disconnect(); return false; }
  S.dropLink = false; S.retry = 0;
  setState('connected');
  await initDevice({ quick: !!opts.quick });
  return true;
}

const KEEPALIVE_MS = 8000;              // Wecker trennt nach ca. 15–20 s ohne Verkehr (Log 13.12.2026)
const KEEPALIVE_BG_MS = 2 * 60 * 1000;   // im Hintergrund noch so lange halten, danach darf die Verbindung fallen
const ALARM_CACHE_MS = 30 * 60 * 1000;   // beim automatischen Wiederverbinden Wecker nicht neu lesen, wenn jünger
const linkKey = l => (l && (l.id || l.name)) || null;

async function keepAlive() {
  const L = S.link;
  if (S.state !== 'connected' || !L || !L.ping) return;
  if (document.hidden && S.hiddenAt && Date.now() - S.hiddenAt > KEEPALIVE_BG_MS) return;
  if (L.lastIo && Date.now() - L.lastIo < KEEPALIVE_MS - 1000) return;   // es lief gerade ohnehin Verkehr
  try {
    const b = await L.ping();
    if (S.link === L && b !== S.battery) { S.battery = b; render(); }
  } catch (e) { /* Trennung meldet der Disconnect-Callback */ }
}

async function initDevice(opts = {}) {
  const L = S.link; let failed = 0;
  const cacheAge = S.alarmsAt ? Date.now() - S.alarmsAt : Infinity;
  const useCache = opts.quick && S.alarmsKey === linkKey(L) && cacheAge < ALARM_CACHE_MS;
  const step = async fn => { try { await fn(); } catch (e) { failed++; addLog('!', 'init', e.message || e); } };
  // Sicherheitsnetz: eine Probevibration, deren „Aus“ nie ankam (Abbruch, Hintergrund), hier sicher beenden
  await step(async () => { await L.vibrate(false); try { localStorage.removeItem('shakeup.vibOn'); } catch (e) { /* ignorieren */ } });
  // Diagnose: Geräteuhr VOR dem Stellen lesen – zeigt, ob sie nach dem Einschalten auf eine Standardzeit springt
  await step(async () => {
    const c = parseFF09(await L.readRaw(0xff09));
    if (c) {
      const diff = Math.round((c.date - new Date()) / 60000);
      addLog(Math.abs(diff) >= 2 ? '!' : '·', 'Geräteuhr', `vor dem Stellen ${pad(c.day)}.${pad(c.month)}.${c.year} ${pad(c.h)}:${pad(c.m)}:${pad(c.s)} (Abweichung ${diff} Min.)`);
    }
  });
  await step(async () => { await L.writeClock(new Date()); S.clockSync = new Date(); });
  await step(async () => { S.battery = await L.readBattery(); render(); });
  await step(async () => { S.strength = await L.readStrength(); render(); });
  // FF04 nur lesen (nie schreiben): Byte 2..3 = vermutlich Weckdauer, Byte 4..5 = vermutlich Schlummerintervall (Sekunden, little-endian)
  await step(async () => {
    const f = parseFF04(await L.readRaw(0xff04));
    if (f && f.snoozeSec >= 60 && f.snoozeSec <= 3600) { S.snooze = f.snoozeSec; S.snoozeSrc = 'device'; render(); }
  });
  await step(readDeviceClock);
  if (useCache) {
    addLog('·', 'Wecker', `aus Zwischenspeicher (vor ${Math.round(cacheAge / 60000)} Min. gelesen)`);
  } else {
    await step(async () => { S.deviceId = await L.readDeviceId(); render(); });
    await step(loadAlarms);
  }
  clearInterval(S.poll);
  S.poll = setInterval(keepAlive, KEEPALIVE_MS / 2);
  render();
  if (failed) toast('Einige Werte konnten nicht gelesen werden. Details unter „Für Tüftler“.', 'err', 5000);
}

async function readDeviceClock() {
  const u8 = await S.link.readRaw(0xff09);
  const c = parseFF09(u8);
  S.devClock = c ? { ...c, at: new Date() } : null;
  render();
}

async function loadAlarms() {
  const bySlot = new Map();
  // Wie die Original-App alle 8 Blöcke (64 Plätze) lesen – sonst bleiben Wecker in hohen Plätzen unsichtbar, klingeln aber.
  for (let i = 0; i < 8; i++) {
    const parsed = parseAlarmList(await S.link.readAlarmChunk(i));
    parsed.forEach(a => bySlot.set(a.slot, a));
    if (i === 0) { S.alarms = [...bySlot.values()].sort((a, b) => a.slot - b.slot); render(); }
  }
  S.alarms = [...bySlot.values()].sort((a, b) => a.slot - b.slot);
  S.alarmsAt = Date.now(); S.alarmsKey = linkKey(S.link);
  render();
}

function onLinkDisconnect() {
  clearInterval(S.poll);
  if (S.testTimer) { clearInterval(S.testTimer); S.testTimer = null; }
  if (S.state === 'disconnected') return;
  setState('disconnected');
  if (!S.manual && !S.demo) {
    if (!document.hidden) toast('Verbindung getrennt.', 'err');
    scheduleReconnect();
  }
}

const RETRY_DELAYS = NATIVE ? [1000, 2500, 5000, 8000, 12000] : [1500, 4000, 8000];
function scheduleReconnect() {
  if (document.hidden || !S.link) return;
  if (S.retry >= RETRY_DELAYS.length) {
    if (NATIVE && S.state === 'disconnected' && !S.manual && !S.demo) toast('Gerät nicht erreichbar. Tippe auf Verbinden.', 'err', 6000);
    return;
  }
  const delay = RETRY_DELAYS[S.retry]; S.retry++;
  addLog('·', 'Verbindung', `neuer Versuch in ${delay / 1000} s (${S.retry}/${RETRY_DELAYS.length})`);
  clearTimeout(S.rt);
  S.rt = setTimeout(async () => {
    if (S.state !== 'disconnected' || document.hidden || S.manual) return;
    const ok = await connectWith(S.link, { silent: true, wait: true, quick: true });
    if (ok && !document.hidden) toast('Wieder verbunden.');
    else if (S.link) { S.dropLink = false; scheduleReconnect(); }
  }, delay);
}

async function onConnect() {
  if (S.state === 'connecting') { S.tok++; S.manual = true; try { S.link && S.link.disconnect(); } catch (e) {} setState('disconnected'); return; }
  if (!BT_OK) { toast('Bitte in Chrome auf Android öffnen.', 'err'); return; }
  S.manual = false; S.retry = 0; clearTimeout(S.rt);
  let link = S.link && !S.demo && !S.dropLink ? S.link : null;
  if (!link && NATIVE) { try { link = (await NativeLink.known())[0] || null; } catch (e) { link = null; } }
  if (!link) {
    try { link = await Link.choose(); }
    catch (e) { const fm = friendly(e, 'Gerätesuche'); toast(fm, e.name === 'NotFoundError' || fm === 'Kein Gerät ausgewählt.' ? 'ok' : 'err'); return; }
  }
  await connectWith(link);
}

async function startDemo() {
  S.demo = true; S.manual = false; S.alarms = []; S.battery = null;
  await connectWith(new MockLink());
}

// Läuft gerade eine Probevibration, vor dem Trennen das „Aus“ senden (höchstens 1,5 s warten)
async function stopVibBeforeDrop() {
  if (!S.testTimer || S.state !== 'connected' || !S.link) { stopTestLocal(); return; }
  stopTestLocal();
  try { await Promise.race([S.link.vibrate(false), sleep(1500)]); } catch (e) { /* ignorieren */ }
}
async function onDisconnectClick() {
  await stopVibBeforeDrop();
  if (S.link && !S.demo && S.state !== 'disconnected') addLog('·', 'Verbindung', 'manuell getrennt');
  if (S.link) S.link.since = 0;   // eigene Trennung nicht als Abbruch werten
  S.manual = true; clearTimeout(S.rt); S.tok++;
  stopTestLocal();
  try { S.link && S.link.disconnect(); } catch (e) {}
  if (S.demo) { S.demo = false; S.link = null; S.alarms = []; S.battery = null; S.strength = null; S.deviceId = null; }
  setState('disconnected');
}

async function autoReconnect() {
  if (!BT_OK) return;
  let list = [];
  try { list = await Link.known(); } catch (e) { return; }
  if (!list.length || S.state !== 'disconnected' || S.demo) return;
  const ok = await connectWith(list[0], { silent: true, wait: true });
  if (!ok && NATIVE && S.state === 'disconnected' && !S.manual) scheduleReconnect();
}

/* ---------- Aktionen ---------- */
async function sendOk(cmd) {
  const reply = await S.link.sendCommand(cmd);
  // Toleriert vorangestellte, unaufgeforderte Notifies (z. B. "ShakeUp_String Notif")
  if (!/^ok|ok!/i.test(reply)) throw new Error('Gerät antwortet: ' + reply);
  return reply;
}
function upsertAlarm(a) {
  const full = { ...a, empty: false };
  S.alarms = S.alarms.filter(x => x.slot !== a.slot).concat(full).sort((x, y) => x.slot - y.slot);
}
async function toggleAlarm(slot) {
  if (!needConn()) return;
  const cur = S.alarms.find(a => a.slot === slot); if (!cur) return;
  const next = { ...cur, on: !cur.on };
  const r = await guard('Wecker schalten', async () => { await sendOk(formatAlarmCommand(next)); return true; });
  if (r) { upsertAlarm(next); toast(next.on ? 'Wecker eingeschaltet.' : 'Wecker ausgeschaltet.'); }
  render();
}
async function setStrength(v) {
  if (!needConn()) return;
  const r = await guard('Stärke setzen', async () => { await S.link.writeStrength(v); return true; });
  if (r) { S.strength = v; toast(`Stärke ${v} gespeichert.`); }
  render();
}
async function setSnooze(min) {
  if (!needConn()) return;
  const r = await guard('Schlummern', async () => { await sendOk(`set SnoozeInterval ${min * 60}`); return true; });
  if (r) { S.snooze = min * 60; S.snoozeSrc = 'app'; try { localStorage.setItem('shakeup.snooze', String(S.snooze)); } catch (e) {} toast(`Schlummern: ${min} Minuten.`); }
  render();
}

async function setClockNow() {
  if (!needConn()) return;
  const r = await guard('Uhr stellen', async () => { await S.link.writeClock(new Date()); S.clockSync = new Date(); return true; });
  if (r) { toast('Uhr gestellt.'); await guard('Uhr lesen', readDeviceClock); }
  render();
}
async function reconnectNow() {
  if (S.demo) return;
  if (S.state !== 'disconnected') { await stopVibBeforeDrop(); S.manual = true; clearTimeout(S.rt); S.tok++; stopTestLocal(); try { S.link && S.link.disconnect(); } catch (e) {} setState('disconnected'); await sleep(400); }
  await onConnect();
}

/* ---------- Tabs ---------- */
function setTab(t) {
  S.tab = t; try { localStorage.setItem('shakeup.tab', t); } catch (e) { /* ignorieren */ }
  renderTabs(); window.scrollTo(0, 0);
}
function renderTabs() {
  $('tab-wecker').hidden = S.tab !== 'wecker'; $('tab-einst').hidden = S.tab !== 'einst';
  document.querySelectorAll('#nav [data-t]').forEach(b => { if (b.dataset.t === S.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  const upd = S.upd.latest > APP_CODE && APP_CODE > 0;
  $('updBadge').hidden = !upd;
}

/* ---------- Updates ---------- */
async function checkUpdate(manual) {
  if (S.upd.checking) return;
  S.upd.checking = true; S.upd.msg = ''; renderApp();
  try {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 10000);
    const res = await fetch(REL_API, { headers: { Accept: 'application/vnd.github+json' }, signal: ctl.signal });
    clearTimeout(to);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const code = parseVersionCode((await res.json()).body);
    if (code == null) throw new Error('keine Versionsangabe');
    S.upd.latest = code;
    try { localStorage.setItem('shakeup.updLatest', String(code)); localStorage.setItem('shakeup.updCheck', String(Date.now())); } catch (e) { /* ignorieren */ }
    S.upd.msg = code > APP_CODE && APP_CODE > 0 ? '' : 'Du hast die neueste Version.';
  } catch (e) {
    S.upd.msg = manual ? 'Suche nicht möglich. Bitte Internetverbindung prüfen.' : '';
  }
  S.upd.checking = false; render();
}
function autoCheckUpdate() {
  try {
    const last = parseInt(localStorage.getItem('shakeup.updCheck'), 10) || 0;
    if (Date.now() - last < 24 * 3600 * 1000) return;
  } catch (e) { /* ignorieren */ }
  checkUpdate(false);
}
async function downloadUpdate() {
  try { if (NATIVE) await Browser.open({ url: APK_URL }); else window.open(APK_URL, '_blank'); }
  catch (e) { toast('Link konnte nicht geöffnet werden.', 'err'); }
}

/* Probevibration */
async function startTest() {
  if (!needConn() || S.testTimer || S.testStarting) return;   // Doppeltipp abfangen
  S.testStarting = true;
  try { localStorage.setItem('shakeup.vibOn', '1'); } catch (e) { /* ignorieren */ }
  const ok = await guard('Probevibration', async () => { await S.link.vibrate(true); return true; });
  S.testStarting = false;
  if (!ok) {
    // Schreiben gemeldet als Fehler, kann aber trotzdem angekommen sein -> vorsichtshalber ausschalten
    if (S.state === 'connected') { try { await S.link.vibrate(false); } catch (e) { /* ignorieren */ } }
    return;
  }
  S.testEnd = Date.now() + 3000;
  S.testTimer = setInterval(() => { if (Date.now() >= S.testEnd) stopTest(); else renderVibTest(); }, 200);
  renderVibTest();
}
function stopTestLocal() { clearInterval(S.testTimer); S.testTimer = null; renderVibTest(); }
async function stopTest() {
  stopTestLocal();
  if (S.state === 'connected') {
    const ok = await guard('Vibration stoppen', async () => { await S.link.vibrate(false); return true; });
    if (ok) { try { localStorage.removeItem('shakeup.vibOn'); } catch (e) { /* ignorieren */ } }
  }
}

// Notaus: FF07 = 00 senden, auch wenn die App selbst keine Probevibration gestartet hat
async function vibOffNow() {
  if (!needConn()) return;
  stopTestLocal();
  const ok = await guard('Vibration aus', async () => { await S.link.vibrate(false); return true; });
  if (ok) { try { localStorage.removeItem('shakeup.vibOn'); } catch (e) { /* ignorieren */ } toast('Aus-Befehl gesendet.'); }
}

/* Bearbeiten-Sheet */
function openSheet(slot) {
  if (!needConn()) return;
  let a = S.alarms.find(x => x.slot === slot && !x.empty);
  let isNew = false;
  if (!a) {
    isNew = true;
    const used = new Set(S.alarms.filter(x => !x.empty).map(x => x.slot));
    let free = -1; for (let i = 0; i < SLOT_COUNT; i++) if (!used.has(i)) { free = i; break; }
    if (free < 0) { toast('Alle Wecker-Plätze sind belegt.', 'err'); return; }
    a = { slot: free, h: 7, m: 0, mask: maskFromDays([1, 2, 3, 4, 5]), on: true, dur: 30 };
  }
  S.edit = { ...a, isNew };
  $('sheetTitle').textContent = isNew ? 'Neuer Wecker' : 'Wecker bearbeiten';
  $('timeInput').value = `${pad(a.h)}:${pad(a.m)}`;
  renderSheet();
  $('backdrop').classList.add('open'); $('sheet').classList.add('open');
  document.body.style.overflow = 'hidden';
}
function closeSheet() {
  S.edit = null; $('backdrop').classList.remove('open'); $('sheet').classList.remove('open');
  document.body.style.overflow = '';
}
function renderSheet() {
  const e = S.edit; if (!e) return;
  $('dayChips').innerHTML = DISPLAY_DAYS.map(d =>
    `<button data-act="day" data-d="${d}" aria-pressed="${e.mask[maskIndexOf(d)] === 'Y'}">${DAY_SHORT[d]}</button>`).join('');
  const durs = [30, 60, 120]; if (!durs.includes(e.dur)) durs.push(e.dur);
  $('durChips').style.gridTemplateColumns = `repeat(${durs.length},1fr)`;
  $('durChips').innerHTML = durs.map(s =>
    `<button data-act="dur" data-s="${s}" aria-pressed="${e.dur === s}"><b>${s} Sek.</b></button>`).join('');
  $('sheetOn').setAttribute('aria-checked', String(e.on));
  $('sheetSave').disabled = S.saving;
}
async function saveSheet() {
  const e = S.edit; if (!e || S.saving) return;
  const mt = /^(\d{1,2}):(\d{2})/.exec($('timeInput').value);
  if (!mt) { toast('Bitte eine Uhrzeit wählen.', 'err'); return; }
  if (!/Y/.test(e.mask)) { toast('Bitte mindestens einen Wochentag wählen.', 'err'); return; }
  const a = { slot: e.slot, h: +mt[1], m: +mt[2], mask: e.mask, on: e.on, dur: e.dur };
  S.saving = true; renderSheet();
  const r = await guard('Wecker speichern', async () => { await sendOk(formatAlarmCommand(a)); return true; });
  S.saving = false;
  if (r) { upsertAlarm(a); closeSheet(); toast('Wecker gespeichert.'); } else renderSheet();
  render();
}

/* Testbereich */
const hexLine = u8 => `${hexOf(u8)}   "${asciiOf(u8)}"`;
async function rawReadStrength() {
  const v = await guard('Lesen FF06', () => S.link.readStrength());
  if (v !== undefined) $('rawOut').textContent = `FF06 zurückgelesen: ${v}`;
}
async function rawWriteVal(v) {
  if (!needConn()) return;
  if (!Number.isInteger(v) || v < 0 || v > 255) { toast('Bitte eine Zahl von 0 bis 255 eingeben.', 'err'); return; }
  const ok = await guard('Schreiben FF06', async () => { await S.link.writeStrength(v); return true; });
  if (ok) { $('rawOut').textContent = `FF06 = ${v} geschrieben.`; await rawReadStrength(); }
}
async function readUnk(key) {
  if (!needConn()) return;
  const id = parseInt(key.replace(/^ff/i, ''), 16) + 0xff00;
  const v = await guard('Lesen ' + key.toUpperCase(), () => S.link.readRaw(id));
  S.unk.set(key.toUpperCase(), v ? hexLine(v) : 'Fehler beim Lesen');
  $('unkOut').textContent = [...S.unk].map(([k, t]) => `${k}: ${t}`).join('\n');
}
async function sendConsole() {
  if (!needConn()) return;
  const cmd = $('cmdInput').value.trim(); if (!cmd) return;
  $('cmdOut').textContent = `→ ${cmd}\n… warte auf Antwort`;
  try { const r = await S.link.sendCommand(cmd); $('cmdOut').textContent = `→ ${cmd}\n← ${r}`; }
  catch (e) { $('cmdOut').textContent = `→ ${cmd}\n! ${friendly(e, 'Fehler')}`; }
}
async function copyLog() {
  const text = logLines.join('\n');
  try { await navigator.clipboard.writeText(text); toast('Log kopiert.'); }
  catch (e) {
    try { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); toast('Log kopiert.'); }
    catch (e2) { toast('Kopieren nicht möglich.', 'err'); }
  }
}

async function forgetDevice() {
  if (!NATIVE) return;
  onDisconnectClick();
  try { await NativeLink.forget(); } catch (e) { /* ignorieren */ }
  S.link = null; S.dropLink = false; S.alarmsAt = 0; S.alarmsKey = null;
  render();
  toast('Gerät vergessen. Tippe auf Verbinden, um ein Gerät zu wählen.');
}

/* ---------- Rendering ---------- */
function render() { renderTabs(); renderHero(); renderAlarms(); renderStrength(); renderVibTest(); renderDevice(); renderSnooze(); renderClock(); renderApp(); }

function pillHtml() {
  const map = { connected: ['ok', S.demo ? 'Demo' : 'Verbunden'], connecting: ['warn', 'Verbinde…'], disconnected: ['bad', 'Getrennt'] };
  const [c, t] = map[S.state];
  return `<span class="pill ${c}" role="status"><span class="dot"></span>${t}</span>`;
}

function renderHero() {
  let html = '';
  const conn = S.state === 'connected';
  const bad = conn && strengthInvalid(S.strength);
  if (conn) {
    const n = nextAlarm(S.alarms);
    html = `<div class="hero-top"><div class="label">Nächster Wecker</div>${pillHtml()}</div>`;
    if (n) html += `<div class="big">${DAY_SHORT[n.when.getDay()]} ${pad(n.alarm.h)}:${pad(n.alarm.m)}</div><div class="sub">${formatRemaining(n.ms)}</div>`;
    else html += `<div class="big mid">Kein Wecker aktiv</div><div class="sub">Lege unten einen neuen Wecker an.</div>`;
    if (bad) html += `<div class="herowarn" role="alert">Stärke steht auf ${S.strength} – der Wecker vibriert nicht! Bitte Stufe wählen.</div>`;
    if (S.battery != null) {
      const cls = S.battery < 15 ? 'low' : S.battery < 30 ? 'mid' : '';
      html += `<div class="batt ${cls}"><span>Akku</span><div class="meter" role="img" aria-label="Akku ${S.battery} Prozent"><i style="width:${Math.min(100, S.battery)}%"></i></div><span>${S.battery} %</span></div>`;
    }
    if (S.demo) html += `<div class="note">Demo-Modus – kein echtes Gerät verbunden.</div>`;
  } else if (!BT_OK) {
    html = `<div class="hero-top"><div class="label">Bluetooth nicht verfügbar</div>${pillHtml()}</div><div class="big mid">Bitte in Chrome auf Android öffnen</div><div class="sub">Dieser Browser unterstützt kein Web Bluetooth.</div><button class="linkbtn" data-act="demo">Demo ansehen</button>`;
  } else if (S.state === 'connecting') {
    html = `<div class="hero-top"><div class="label">Shake:Up</div>${pillHtml()}</div><div class="big mid">Verbinde…</div><div class="sub">Das Gerät wird gesucht. Einen Moment bitte.</div><button class="btn block" data-act="connect">Abbrechen</button>`;
  } else {
    html = `<div class="hero-top"><div class="label">Shake:Up</div>${pillHtml()}</div><div class="big mid">Nicht verbunden</div><div class="sub">Schalte das Gerät ein und tippe auf Verbinden.</div><button class="btn primary block" data-act="connect">Verbinden</button><button class="linkbtn" data-act="demo">Demo ansehen</button>`;
  }
  $('hero').innerHTML = html;
  $('addBtn').disabled = S.state !== 'connected';
}

function renderAlarms() {
  const list = S.alarms.filter(a => !a.empty);
  if (!list.length) {
    $('alarms').innerHTML = `<div class="card empty">${S.state === 'connected' ? 'Noch kein Wecker angelegt.' : 'Verbinde dein Shake:Up, um die Wecker zu sehen.'}</div>`;
    return;
  }
  $('alarms').innerHTML = list.map(a => {
    const time = `${pad(a.h)}:${pad(a.m)}`;
    const days = DISPLAY_DAYS.map(d => `<span class="dchip ${a.mask[maskIndexOf(d)] === 'Y' ? 'on' : ''}">${DAY_SHORT[d]}</span>`).join('');
    return `<article class="card alarm ${a.on ? '' : 'off'}">
      <button class="alarm-main" data-act="editAlarm" data-slot="${a.slot}" aria-label="Wecker ${time}, ${maskLabel(a.mask)}, ${a.on ? 'an' : 'aus'}. Bearbeiten">
        <span class="time">${time}</span><span class="days">${days}</span>
        <span class="meta">${a.on ? 'An' : 'Aus'} · ${maskLabel(a.mask)} · ${a.dur} Sek.</span></button>
      <button class="sw" role="switch" aria-checked="${a.on}" aria-label="Wecker ${time} ${a.on ? 'ausschalten' : 'einschalten'}" data-act="toggleAlarm" data-slot="${a.slot}"></button>
    </article>`;
  }).join('');
}

function renderStrength() {
  const labels = ['sanft', 'leicht', 'mittel', 'stark', 'kräftig'];
  const conn = S.state === 'connected';
  const dis = conn ? '' : 'disabled';
  $('strength').innerHTML = labels.map((l, i) =>
    `<button data-act="strength" data-v="${i + 1}" aria-pressed="${S.strength === i + 1}" ${dis}><b>${i + 1}</b><span>${l}</span></button>`).join('');
  $('strengthWarn').innerHTML = conn && strengthInvalid(S.strength)
    ? `<div class="warnbox" role="alert" style="margin:0 0 14px">Stärke steht auf ${S.strength} – der Wecker vibriert nicht! Bitte Stufe wählen.</div>` : '';
}

function renderVibTest() {
  const el = $('vibTest'); if (!el) return;
  if (S.testTimer) {
    const left = Math.max(0, Math.ceil((S.testEnd - Date.now()) / 1000));
    el.innerHTML = `<div class="count" role="status"><span>Vibriert …</span><strong>noch ${left} s</strong></div><button class="btn danger block" data-act="stopTest">Stopp</button>`;
  } else {
    const dis = S.state === 'connected' ? '' : 'disabled';
    el.innerHTML = `<button class="btn primary block" data-act="startTest" ${dis}>Probevibration</button>` +
      `<button class="btn block" style="margin-top:10px" data-act="vibOff" ${dis}>Vibration sofort aus</button>`;
  }
}

function renderDevice() {
  const conn = S.state === 'connected';
  const st = { connected: S.demo ? 'Demo' : 'Verbunden', connecting: 'Verbinde…', disconnected: 'Getrennt' }[S.state];
  const rows = [
    ['Name', S.link ? esc(S.link.name) : '–'],
    ['Verbindung', st],
    ['Akku', S.battery != null && conn ? S.battery + ' %' : '–']
  ];
  const kv = rows.map(([k, v]) => `<div class="kv"><span class="k">${k}</span><span class="v">${v}</span></div>`).join('');
  const small = `<p class="small" style="margin:10px 0 0">FF12 (Geräte-ID): ${S.deviceId ? `<span class="mono">${hexOf(S.deviceId)}</span>` : '–'}${NATIVE && S.link && S.link.mtu ? ` · MTU ${S.link.mtu}` : ''}</p>`;
  let btns = '';
  if (!S.demo) btns += `<button class="btn small" data-act="reconnect" ${BT_OK ? '' : 'disabled'}>Neu verbinden</button>`;
  btns += `<button class="btn small" data-act="disconnect" ${S.state === 'disconnected' ? 'disabled' : ''}>${S.demo ? 'Demo beenden' : 'Trennen'}</button>`;
  if (NATIVE) btns += `<button class="btn small" data-act="forgetDevice">Anderes Gerät wählen</button>`;
  $('cDevice').innerHTML = `<h3 class="cardh">Gerät</h3>${kv}${small}<div class="row" style="margin-top:14px">${btns}</div>`;
}

function renderSnooze() {
  const dis = S.state === 'connected' ? '' : 'disabled';
  const opts = [5, 10, 15, 20];
  let hint = 'Der aktuelle Wert ließ sich vom Gerät nicht lesen.';
  if (S.snooze) {
    const min = S.snooze / 60;
    const txt = Number.isInteger(min) ? `${min} Min.` : `${S.snooze} Sek.`;
    hint = S.snoozeSrc === 'device' ? `Aktuell: ${txt} (laut Gerät)` : `Zuletzt gewählt: ${txt}`;
    if (!opts.includes(min)) hint += ' – passt zu keiner der Stufen oben.';
  }
  $('snoozeCard').innerHTML = `<h3 class="cardh">Schlummern</h3><div class="seg four" role="group" aria-label="Schlummerdauer">${opts.map(m =>
    `<button data-act="snooze" data-m="${m}" aria-pressed="${S.snooze === m * 60}" ${dis}><b>${m}</b><span>Min.</span></button>`).join('')}</div>
    <p class="hint">${hint}</p>`;
}

function renderClock() {
  const c = S.devClock;
  let body = '<p class="small" style="margin:0">Noch nicht gelesen.</p>';
  if (c) {
    const diff = Math.round((c.date - c.at) / 60000);
    body = `<div class="kv"><span class="k">Uhr im Gerät</span><span class="v">${DAY_SHORT[c.weekday]} ${pad(c.day)}.${pad(c.month)}.${c.year}, ${pad(c.h)}:${pad(c.m)}:${pad(c.s)} Uhr</span></div>` +
      (Math.abs(diff) >= 2 ? `<p class="warnbox" style="margin:10px 0 0">Die Geräteuhr weicht etwa ${Math.abs(diff)} Min. von der Handyzeit ab.</p>` : `<p class="small" style="margin:10px 0 0">Stimmt mit der Handyzeit überein.</p>`);
  }
  $('cClock').innerHTML = `<h3 class="cardh">Geräteuhr</h3>${body}<button class="btn block" style="margin-top:14px" data-act="setClock" ${S.state === 'connected' ? '' : 'disabled'}>Uhr jetzt stellen</button>`;
}

function renderApp() {
  const u = S.upd, newer = u.latest > APP_CODE && APP_CODE > 0;
  let line = '';
  if (u.checking) line = '<p class="updline">Suche …</p>';
  else if (newer) line = `<p class="updline">Version 1.0.${u.latest} verfügbar</p><button class="btn primary block" style="margin-top:12px" data-act="download">Herunterladen</button>`;
  else if (u.msg) line = `<p class="updline">${esc(u.msg)}</p>`;
  $('cApp').innerHTML = `<h3 class="cardh">App &amp; Updates</h3>
    <div class="kv"><span class="k">Version</span><span class="v">${esc(APP_NAME)}${APP_CODE ? ` (Build ${APP_CODE})` : ''}</span></div>
    <button class="btn block" style="margin-top:12px" data-act="checkUpdate" ${u.checking ? 'disabled' : ''}>Nach Update suchen</button>${line}`;
}

/* ---------- Ereignisse ---------- */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
  const d = el.dataset;
  switch (d.act) {
    case 'connect': onConnect(); break;
    case 'tab': setTab(d.t); break;
    case 'reconnect': reconnectNow(); break;
    case 'setClock': setClockNow(); break;
    case 'checkUpdate': checkUpdate(true); break;
    case 'download': downloadUpdate(); break;
    case 'demo': startDemo(); break;
    case 'disconnect': onDisconnectClick(); break;
    case 'newAlarm': openSheet(-1); break;
    case 'editAlarm': openSheet(+d.slot); break;
    case 'toggleAlarm': toggleAlarm(+d.slot); break;
    case 'strength': setStrength(+d.v); break;
    case 'snooze': setSnooze(+d.m); break;
    case 'startTest': startTest(); break;
    case 'stopTest': stopTest(); break;
    case 'vibOff': vibOffNow(); break;
    case 'sheetCancel': closeSheet(); break;
    case 'sheetSave': saveSheet(); break;
    case 'sheetOn': if (S.edit) { S.edit.on = !S.edit.on; renderSheet(); } break;
    case 'day': if (S.edit) { const i = maskIndexOf(+d.d); const c = S.edit.mask.split(''); c[i] = c[i] === 'Y' ? 'N' : 'Y'; S.edit.mask = c.join(''); renderSheet(); } break;
    case 'preset': if (S.edit) { S.edit.mask = maskFromDays(d.p === 'work' ? [1, 2, 3, 4, 5] : d.p === 'weekend' ? [6, 0] : [0, 1, 2, 3, 4, 5, 6]); renderSheet(); } break;
    case 'dur': if (S.edit) { S.edit.dur = +d.s; renderSheet(); } break;
    case 'rawZero': rawWriteVal(0); break;
    case 'rawRead': if (needConn()) rawReadStrength(); break;
    case 'rawWrite': rawWriteVal(parseInt($('rawVal').value, 10)); break;
    case 'readUnk': readUnk(d.u); break;
    case 'readAllUnk': (async () => { for (const k of ['ff04', 'ff05', 'ff08', 'ff09', 'ff0a', 'ff12']) await readUnk(k); })(); break;
    case 'cmdSend': sendConsole(); break;
    case 'forgetDevice': forgetDevice(); break;
    case 'logCopy': copyLog(); break;
    case 'logClear': logLines.length = 0; $('log').textContent = ''; break;
  }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && S.edit) closeSheet(); });
document.addEventListener('visibilitychange', () => {
  addLog('·', 'App', document.hidden ? 'im Hintergrund' : 'im Vordergrund');
  if (document.hidden) { S.hiddenAt = Date.now(); if (S.testTimer) stopTest(); return; }
  S.hiddenAt = 0;
  render();
  if (S.state === 'disconnected' && S.link && !S.manual && !S.demo) {
    // direkt wiederverbinden, Wecker aus dem Zwischenspeicher
    S.retry = 0; clearTimeout(S.rt);
    connectWith(S.link, { silent: true, quick: true }).then(ok => { if (!ok && S.state === 'disconnected' && !S.manual) scheduleReconnect(); });
  }
  else if (NATIVE && S.state === 'connected' && !S.demo && S.link) {
    // Nach Rückkehr in die App prüfen, ob die Verbindung noch lebt (Android meldet Abbrüche im Hintergrund nicht immer)
    const L = S.link;
    L.readBattery().then(v => { S.battery = v; render(); }).catch(() => {
      if (S.link === L && S.state === 'connected') { L.disconnect(); S.retry = 0; onLinkDisconnect(); }
    });
  }
});
window.addEventListener('pagehide', () => { if (S.testTimer) stopTest(); });
setInterval(() => { if (!document.hidden && S.state === 'connected') renderHero(); }, 30000);

/* ---------- Start ---------- */
if (NATIVE) document.documentElement.classList.add('native');
$('tueftler').addEventListener('toggle', () => { if ($('tueftler').open) { $('log').textContent = logLines.join('\n'); } });
render();
if (/[?&]demo\b/.test(location.search)) startDemo(); else autoReconnect();
setTimeout(autoCheckUpdate, 2500);
})();
