/* Patcht das Android-Plugin @capacitor-community/bluetooth-le nach npm install:
   Das Ereignis „disconnected|<id>“ bekommt den GATT-Status der Trennung mit
   ({ status, statusName }), damit die App den Grund protokollieren kann.
   Idempotent; bricht mit Fehler ab, wenn sich der Plugin-Code geändert hat. */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const DIR = 'node_modules/@capacitor-community/bluetooth-le/android/src/main/java/com/capacitorjs/community/plugins/bluetoothle/';
const MARK = '/* shakeup-patch */';

function patch(file, edits) {
  const path = DIR + file;
  if (!existsSync(path)) { console.error('patch-ble: Datei fehlt: ' + path); process.exit(1); }
  let src = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');   // Plugin-Quellen haben CRLF
  if (src.includes(MARK)) { console.log('patch-ble: ' + file + ' bereits gepatcht'); return; }
  for (const [from, to] of edits) {
    if (!src.includes(from)) { console.error('patch-ble: Ankerstelle nicht gefunden in ' + file + ':\n' + from); process.exit(1); }
    src = src.replace(from, to);
  }
  writeFileSync(path, src);
  console.log('patch-ble: ' + file + ' gepatcht');
}

patch('Device.kt', [
  ['    private var connectionState = STATE_DISCONNECTED\n',
   '    private var connectionState = STATE_DISCONNECTED\n    ' + MARK + ' @Volatile var lastDisconnectStatus: Int = -1\n'],
  ['            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {\n                connectionState = STATE_DISCONNECTED\n                notifyDisconnect()',
   '            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {\n                connectionState = STATE_DISCONNECTED\n                lastDisconnectStatus = status\n                notifyDisconnect()']
]);

patch('BluetoothLe.kt', [
  ['            notifyListeners("disconnected|${deviceId}", null)',
   '            ' + MARK + '\n            val info = JSObject()\n            val st = deviceMap[deviceId]?.lastDisconnectStatus ?: -1\n            info.put("status", st)\n            info.put("statusName", if (st >= 0) gattStatusName(st) else "unknown")\n            notifyListeners("disconnected|${deviceId}", info)\n            deviceMap[deviceId]?.lastDisconnectStatus = -1']
]);
