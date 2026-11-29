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
`--gif PATH`, `--dry-run`, `--leds N` (nur für `--dry-run`), `--keep-brightness`,
`--farbe W,R,G,B` (Basisfarbe, Default `BASE_WRGB`), `--out PATH` (mit `--dry-run`: Roh-Movie als .bin).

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

## Farbvarianten und Mehrfach-Upload

Mit `--stil lebendig --seed 42 --farbe ...` entstehen Varianten mit gleichem Flackern, nur anderer Farbe:

```bash
python3 20261128_twinkly_kerzenlicht.py --dry-run --stil lebendig --seed 42 --farbe 0,255,140,0 --out 20261128_twinkly_kerze_bernstein.bin
```

Fertig im Ordner: `20261128_twinkly_kerze_rot.bin` (0,255,0,0), `..._bernstein.bin` (0,255,140,0),
`..._orange.bin` (0,255,80,0) sowie die bestehende `20261128_twinkly_kerzenlicht_lebendig_szene.bin`.

`20261128_twinkly_kerzen_upload.ps1` (Windows PowerShell, kein Python) löscht nach Rückfrage (`ja`) **alle**
Szenen auf der Kette und lädt vier hoch: *Kerzenschein*, *Kerze Rot*, *Kerze Bernstein*, *Kerze Orange*.
Danach läuft *Kerzenschein* bei 100 % Helligkeit. Bei Token-Fehlern (401, z.B. durch Home Assistant) loggt
es sich neu ein und wiederholt die Anfrage.

```powershell
powershell -ExecutionPolicy Bypass -File .\20261128_twinkly_kerzen_upload.ps1 -HostName 192.168.178.50
```

## Stil "kraeftig" (Kerze im Luftzug)

`--stil kraeftig` ist deutlich sichtbarer als `lebendig`: meist volle Helligkeit, dazu kurze scharfe
Zuckungen (ca. alle 1,25 s je LED, 0,15-0,3 s, bis f ca. 0.35-0.6), mittlere Dips (ca. alle 4 s, bis ca. 0.3-0.5)
und seltene tiefe Dips (ca. alle 17 s, bis 0.25). Min 0.25, Mittel ca. 0.86. Die Farbe bleibt konstant
(nur Helligkeit). Bei Warmweiß rundet der kleine G-Kanal (20) bei f=0.25 auf 5, das Verhältnis driftet dort
um bis zu etwa 10 %; reine Rot-/Amber-/Orange-Varianten sind davon kaum betroffen.

```bash
python3 20261128_twinkly_kerzenlicht.py --dry-run --stil kraeftig --seed 42 --out 20261129_twinkly_kerzenschein_kraeftig.bin
```

Fertig: `20261129_twinkly_kerzenschein_kraeftig.bin`, `..._kerze_rot_kraeftig.bin`, `..._kerze_bernstein_kraeftig.bin`,
`..._kerze_orange_kraeftig.bin`; Vergleich alt/neu: `20261129_twinkly_kerzen_vergleich.gif`.
Upload dieser Variante: `powershell -ExecutionPolicy Bypass -File .\20261128_twinkly_kerzen_upload.ps1 -Stil kraeftig`
(Default `-Stil lebendig` lädt wie bisher die 20261128-Dateien).

### Stil "kraeftig_langsam" (29.11.)
Gleiche Tiefe wie "kraeftig" (bis 25 %), aber etwa halb so haeufige und doppelt so lange Flacker-Momente.
Dateien: `20261129_twinkly_*_langsam.bin`. Hochladen: `... -File .\20261128_twinkly_kerzen_upload.ps1 -Stil langsam`

### Stil "sehr_langsam" (29.11.)
Wie "kraeftig_langsam" (bis 25 %), aber noch seltener und langsamer: ca. 14 Flacker-Momente pro LED und Minute, typische Dauer 0,75 s.
Dateien: `20261129_twinkly_*_sehrlangsam.bin`. Hochladen: `... -File .\20261128_twinkly_kerzen_upload.ps1 -Stil sehrlangsam`

## Laola Rot (Zusatz-Szene)

`python3 -B 20261129_twinkly_laola.py` erzeugt `20261129_twinkly_laola_rot.bin` (72 Frames, 3 Durchgaenge
a 2 s, rotes Band ~60 LEDs von LED 0 bis 399, dunkles warmes Weiss als Hintergrund) und eine Vorschau-GIF.
Hochladen ohne etwas zu loeschen (die Kerzen-Szenen bleiben):

```powershell
powershell -ExecutionPolicy Bypass -File .\20261129_twinkly_laola_upload.ps1
```

Existiert "Laola Rot" schon, passiert nichts. Vorherige Szene und LED-Modus werden danach wiederhergestellt.
