# Twinkly Kerzenlicht

Erzeugt ein ruhiges, nahtlos loopendes Kerzen-Flackern als Movie und lädt es über die
lokale REST-API auf die Twinkly-Lichterkette (z.B. TWS400SPP, 400 LEDs, RGBW).

- Die Farbe bleibt fest warmweiß (W-Kanal plus etwas Rot/Grün), nur die Helligkeit ändert sich.
- Jede LED flackert unabhängig, langsam und sanft, nur nach unten (Default 65–100 %).
- Der Movie wird **zusätzlich** angelegt. Vorhandene Movies ("Cool Sky", "Peachy" …) bleiben erhalten.

## Installation

```bash
pip install requests numpy pillow
```

(`pillow` braucht man nur für die GIF-Vorschau.)

## Verwendung

Rechner und Twinkly müssen im selben Heimnetz sein. `--host` nimmt eine IP oder einen
Hostnamen. Die IP steht in der Twinkly-App (Geräteeinstellungen) oder in der FRITZ!Box unter
*Heimnetz → Netzwerk*; das Gerät heißt dort wahrscheinlich `Twinkly-25ADE1`.

```bash
# Nur Geräteinfos und Movie-Liste anzeigen (ändert nichts)
python3 20261128_twinkly_kerzenlicht.py --host twinkly-25ade1.fritz.box --info

# Erzeugen und hochladen (Name "Kerzenlicht", 12 fps, 40 s Loop)
python3 20261128_twinkly_kerzenlicht.py --host 192.168.178.50

# Etwas tieferes Flackern, 60 s Loop, reproduzierbar
python3 20261128_twinkly_kerzenlicht.py --host 192.168.178.50 --min 0.55 --seconds 60 --seed 7

# Offline testen: kein Netzwerk, nur Vorschau-Dateien
python3 20261128_twinkly_kerzenlicht.py --dry-run --leds 400 --preview kerze.npz --gif kerze.gif
```

Optionen: `--name`, `--min` (minimale Helligkeit, Default 0.65), `--fps` (Default 12), `--seconds`
(Default 40), `--seed`, `--preview PATH` (.npz mit `frames` (frames, leds, 4) uint8 WRGB und `fps`),
`--gif PATH`, `--dry-run`, `--leds N` (nur für `--dry-run`), `--keep-brightness`.

## Hinweise

- Wenn der Movie-Speicher nicht reicht, kürzt das Skript die Loop-Dauer automatisch und sagt das an.
  Wenn auch das nicht reicht, alte Movies in der Twinkly-App löschen.
- Die Helligkeit des Geräts wird auf 100 % gesetzt (`mode: enabled, value: 100`).
  `mode: disabled` hätte auch volle Helligkeit bedeutet, weil der Dimmer dann aus ist.
  Mit `--keep-brightness` bleibt die Helligkeit unverändert.
- Ein `--min` unter etwa 0.5 kann den Farbton durch die 8-Bit-Rundung leicht verschieben.
- Sieht die Farbe völlig falsch aus (z.B. rot statt warmweiß), stimmt die Byte-Reihenfolge nicht.
  Dann im Skript `RGBW_BYTE_ORDER` anpassen (Standard: W, R, G, B).
- Wenn der Movie mit dem gleichen Namen schon existiert, wird er nicht überschrieben, sondern ein
  zweiter angelegt. Den alten in der App löschen.
- Zurück zu einem anderen Effekt: einfach in der Twinkly-App oder in Home Assistant umschalten.
