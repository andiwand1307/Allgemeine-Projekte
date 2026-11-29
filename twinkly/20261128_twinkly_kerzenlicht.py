#!/usr/bin/env python3
"""
Twinkly Kerzenlicht -- ruhiges Kerzen-Flackern als Movie fuer eine Twinkly-Lichterkette.

Erzeugt einen nahtlos loopenden "Movie" (Rohdaten-Frames), in dem jede LED
unabhaengig, langsam und sanft in der Helligkeit schwankt, und laedt ihn ueber
die lokale REST-API (gen2+ Multi-Movie-API) auf das Geraet.

Grundprinzip des Effekts
------------------------
* Feste warmweisse Farbe (BASE_WRGB). Die FARBE AENDERT SICH NIE, nur die
  Helligkeit: jedes Pixel = BASE_WRGB * f, mit EINEM Skalar f fuer alle Kanaele.
* f liegt in [--min, 1.0] (Default 0.65), meistens bei ~1.0. Flackern geht nur
  nach unten (sanfte Dips 0.3-1.5 s, selten ein etwas tieferer).
* Jede LED hat eigenes, unabhaengiges Rauschen; Aenderungsrate pro Frame ist
  begrenzt (kein Glitzern, keine Spruenge).
* Alles ist periodisch ueber die Movie-Laenge konstruiert (zirkulaere Glaettung,
  Dips mit Wrap-around) -> keine sichtbare Naht am Loop-Punkt.

API-Ablauf (siehe upload_movie()):
  POST /xled/v1/login {challenge}            -> authentication_token
  POST /xled/v1/verify {challenge-response}  (Header X-Auth-Token)
  GET  /xled/v1/gestalt                      -> number_of_led, led_profile, movie_capacity, ...
  GET  /xled/v1/movies                       -> vorhandene Movies, available_frames
  POST /xled/v1/led/mode {"mode":"off"}
  POST /xled/v1/movies/new {name, unique_id, descriptor_type, leds_per_frame, frames_number, fps}
  POST /xled/v1/movies/full  (application/octet-stream, alle Frames)
  POST /xled/v1/movies/current {"id": <neue id>}
  POST /xled/v1/led/mode {"mode":"movie"}
  POST /xled/v1/led/out/brightness {"mode":"enabled","type":"A","value":100}

Benoetigt: pip install requests numpy   (pillow nur fuer --gif)
"""

from __future__ import annotations

import argparse
import base64
import math
import os
import sys
import time
import uuid

import numpy as np

# ---------------------------------------------------------------------------
# Konstanten
# ---------------------------------------------------------------------------

# Basisfarbe fuer RGBW-Geraete in der Reihenfolge W, R, G, B.
# Ueberwiegend Weiss-Kanal, etwas Rot und ein wenig Gruen fuer Waerme.
# Kein Kanal ist so klein, dass er bei f=0.65 auf 0 rundet (G: 20*0.65 = 13).
BASE_WRGB = (255, 60, 20, 0)

# Fallback fuer reine RGB-Geraete (Reihenfolge R, G, B): Kerzen-Warmweiss.
BASE_RGB = (255, 140, 40)

# Byte-Reihenfolge pro LED in den Movie-Rohdaten.
# Twinkly RGBW ("rgbw_raw"): W, R, G, B  (xled-docs "LED movie format";
# so nutzen es auch python-xled und die Home-Assistant-Bibliothek ttls).
# Falls die Farbe auf dem Geraet voellig falsch aussieht (z.B. rot statt
# warmweiss), hier die Reihenfolge anpassen. Indizes beziehen sich auf BASE_WRGB.
RGBW_BYTE_ORDER = (0, 1, 2, 3)  # -> W, R, G, B

DEFAULT_FPS = 12           # Geraet meldet frame_rate ~13.2; 12 ist sicher
DEFAULT_SECONDS = 40.0
DEFAULT_MIN = 0.65
DEFAULT_LEDS = 400         # TWS400SPP
DEFAULT_NAME = "Kerzenlicht"

# Maximale Helligkeitsaenderung pro Sekunde (in Einheiten von f).
# 0.6/s bei 12 fps = 0.05 pro Frame.
MAX_RATE_PER_SECOND = 0.6

# Flacker-Stile. "ruhig" = erste Version, "lebendig" = haeufigere, schnellere,
# etwas tiefere Dips (Farbe bleibt gleich, nur Helligkeit).
STYLES = {
    "ruhig": dict(soft_every=7.0, soft_dur=(0.3, 1.5), soft_depth=(0.25, 0.55),
                  deep_every=45.0, deep_dur=(1.0, 2.0), deep_depth=(0.75, 1.0),
                  shimmer=0.08, shimmer_sigma_s=0.6, max_rate=0.6, min=0.65),
    "lebendig": dict(soft_every=2.5, soft_dur=(0.2, 0.9), soft_depth=(0.3, 0.7),
                     deep_every=15.0, deep_dur=(0.6, 1.4), deep_depth=(0.7, 1.0),
                     shimmer=0.15, shimmer_sigma_s=0.3, max_rate=1.8, min=0.55),
    # "kraeftig" = Kerze im Luftzug: meist volle Helligkeit, aber deutlich sichtbar:
    # haeufige kurze scharfe Zuckungen (flick_*), mittlere und seltene tiefe Dips.
    # Kurze Events duerfen schneller sein als die Min-Laenge-Regel (short_events=True),
    # Endglaettung nur leicht (smooth_sigma_frames), damit Zuckungen nicht verschmieren.
    "kraeftig": dict(flick_every=1.25, flick_dur=(0.15, 0.3), flick_depth=(0.72, 1.0),
                     soft_every=4.0, soft_dur=(0.4, 1.0), soft_depth=(0.65, 0.95),
                     deep_every=17.0, deep_dur=(0.6, 1.4), deep_depth=(0.95, 1.0),
                     shimmer=0.05, shimmer_sigma_s=0.3, max_rate=8.0, min=0.25,
                     short_events=True, smooth_sigma_frames=0.45),
    # "kraeftig_langsam" = gleiche Tiefe wie "kraeftig", aber etwa halb so haeufige,
    # rund doppelt so lange Flacker-Momente und langsamere Flanken.
    "kraeftig_langsam": dict(flick_every=2.5, flick_dur=(0.35, 0.7), flick_depth=(0.72, 1.0),
                             soft_every=7.0, soft_dur=(0.9, 2.0), soft_depth=(0.65, 0.95),
                             deep_every=22.0, deep_dur=(1.4, 2.6), deep_depth=(0.95, 1.0),
                             shimmer=0.05, shimmer_sigma_s=0.6, max_rate=3.5, min=0.25,
                             short_events=True, smooth_sigma_frames=0.9),
    # "sehr_langsam" = noch ruhigeres Tempo: seltene, lange, weich laufende Dips bis 25 %.
    "sehr_langsam": dict(flick_every=4.5, flick_dur=(0.6, 1.1), flick_depth=(0.72, 1.0),
                         soft_every=11.0, soft_dur=(1.5, 3.0), soft_depth=(0.65, 0.95),
                         deep_every=30.0, deep_dur=(2.0, 3.5), deep_depth=(0.95, 1.0),
                         shimmer=0.05, shimmer_sigma_s=1.0, max_rate=2.0, min=0.25,
                         short_events=True, smooth_sigma_frames=1.5),
}

OK = 1000  # Twinkly-Erfolgscode


# ---------------------------------------------------------------------------
# Effekt-Erzeugung (offline, ohne Netzwerk)
# ---------------------------------------------------------------------------

def _circular_smooth(x: np.ndarray, sigma_frames: float) -> np.ndarray:
    """Zirkulaere Gauss-Glaettung entlang Achse 0 (periodisch -> nahtloser Loop)."""
    n = x.shape[0]
    if sigma_frames <= 0:
        return x
    freqs = np.fft.rfftfreq(n)  # Zyklen pro Frame
    kernel = np.exp(-2.0 * (math.pi * freqs * sigma_frames) ** 2)
    return np.fft.irfft(np.fft.rfft(x, axis=0) * kernel[:, None], n=n, axis=0)


def _add_dip(dip: np.ndarray, led: int, center: float, length: float, depth: float) -> None:
    """Raised-cosine-Dip (0..depth..0) mit Wrap-around in dip[:, led] einmischen."""
    n = dip.shape[0]
    half = length / 2.0
    start = int(math.floor(center - half))
    end = int(math.ceil(center + half))
    idx = np.arange(start, end + 1)
    phase = (idx - center) / half  # -1..1
    shape = np.where(np.abs(phase) < 1.0, 0.5 * (1.0 + np.cos(math.pi * phase)), 0.0)
    col = idx % n
    # "Soft-max"-Kombination: ueberlappende Dips addieren sich, aber nie > 1
    cur = dip[col, led]
    dip[col, led] = 1.0 - (1.0 - cur) * (1.0 - depth * shape)


def generate_factors(frames: int, leds: int, fps: float, min_factor: float = DEFAULT_MIN,
                     seed: int | None = None, style: str = "ruhig") -> np.ndarray:
    """Helligkeitsfaktoren f[frame, led] in [min_factor, 1.0], periodisch ueber frames."""
    if frames < 2:
        raise ValueError("Mindestens 2 Frames noetig")
    if not 0.0 <= min_factor < 1.0:
        raise ValueError("--min muss in [0, 1) liegen")
    rng = np.random.default_rng(seed)
    span = 1.0 - min_factor               # verfuegbarer Hub nach unten
    st = STYLES[style]
    max_step = st["max_rate"] / fps  # erlaubte Aenderung pro Frame
    seconds = frames / fps

    # D = normierte "Dunkelheit" in [0,1]; f = 1 - span * D
    dip = np.zeros((frames, leds))

    for led in range(leds):
        # sanfte Dips: im Mittel alle ~7 s einer
        n_soft = rng.poisson(seconds / st["soft_every"])
        # seltene, etwas tiefere Dips: im Mittel alle ~45 s einer
        n_deep = rng.poisson(seconds / st["deep_every"])
        events = [(rng.uniform(*st["soft_dur"]), rng.uniform(*st["soft_depth"])) for _ in range(n_soft)]
        events += [(rng.uniform(*st["deep_dur"]), rng.uniform(*st["deep_depth"])) for _ in range(n_deep)]
        if "flick_every" in st:  # nur Stile mit kurzen Zuckungen (aendert ruhig/lebendig nicht)
            n_flick = rng.poisson(seconds / st["flick_every"])
            for _ in range(n_flick):
                dur_s, depth = rng.uniform(*st["flick_dur"]), rng.uniform(*st["flick_depth"])
                length = max(dur_s * fps, 3.0)
                # Zentrum auf ganzen Frame: Spitze wird sicher getroffen
                _add_dip(dip, led, float(rng.integers(0, frames)), length, depth)
        for dur_s, depth in events:
            length = dur_s * fps
            # Mindestlaenge, damit die Flanke die max. Rate nicht ueberschreitet:
            # max. Steigung eines raised cosine = A*pi/L
            amp = span * depth
            if st.get("short_events"):
                # Stil mit eigener (hoher) max_rate: nur Slew-Limiter sichert die Rate
                length = max(length, 3.0)
            else:
                length = max(length, amp * math.pi / (0.8 * max_step), 3.0)
            _add_dip(dip, led, rng.uniform(0, frames), length, depth)

    # leichtes, langsames "Atmen" (nur nach unten, max ~8 % des Hubs)
    shimmer = _circular_smooth(rng.standard_normal((frames, leds)), st["shimmer_sigma_s"] * fps)
    shimmer /= shimmer.std(axis=0, keepdims=True) + 1e-12
    shimmer = st["shimmer"] * (0.5 + 0.5 * np.tanh(shimmer - 0.5))
    dark = 1.0 - (1.0 - dip) * (1.0 - shimmer)

    # Feinglaettung (zirkulaer) gegen Restkanten
    dark = _circular_smooth(dark, st.get("smooth_sigma_frames", 1.0))
    f = 1.0 - span * np.clip(dark, 0.0, 1.0)

    # Sicherheitsnetz: zirkulaerer Slew-Limiter (mehrere Durchlaeufe vor/zurueck)
    for _ in range(4):
        d = np.diff(f, axis=0, append=f[:1])
        if np.abs(d).max() <= max_step + 1e-9:
            break
        for i in list(range(1, frames)) + [0]:
            prev = f[i - 1]
            f[i] = np.clip(f[i], prev - max_step, prev + max_step)
    return np.clip(f, min_factor, 1.0)


def factors_to_frames(factors: np.ndarray, base: tuple[int, ...]) -> np.ndarray:
    """f[frame, led] -> uint8-Pixel [frame, led, channels] = round(base * f)."""
    b = np.asarray(base, dtype=np.float64)
    return np.clip(np.rint(factors[..., None] * b), 0, 255).astype(np.uint8)


def frames_to_bytes(frames: np.ndarray, rgbw: bool) -> bytes:
    """Pixel-Array in die Byte-Reihenfolge des Geraets bringen (frame-major)."""
    if rgbw:
        frames = frames[..., list(RGBW_BYTE_ORDER)]
    return np.ascontiguousarray(frames, dtype=np.uint8).tobytes()


def save_preview(path: str, frames_wrgb: np.ndarray, fps: float, factors: np.ndarray) -> None:
    np.savez_compressed(path, frames=frames_wrgb, fps=np.float64(fps),
                        base_wrgb=np.array(BASE_WRGB, dtype=np.uint8),
                        factors=factors.astype(np.float64))
    print(f"Vorschau gespeichert: {path}  (frames {frames_wrgb.shape}, WRGB, fps {fps})")


def save_gif(path: str, frames_wrgb: np.ndarray, fps: float, max_leds: int = 100) -> None:
    """Einfache GIF-Vorschau: LEDs als Punkte, W-Kanal als warmweiss dargestellt."""
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        print("Pillow fehlt (pip install pillow) -- GIF uebersprungen.")
        return
    w = frames_wrgb[:, :max_leds, 0:1].astype(np.float64)
    rgb = frames_wrgb[:, :max_leds, 1:4].astype(np.float64)
    disp = np.clip(rgb + w / 255.0 * np.array([255, 205, 150]), 0, 255).astype(np.uint8)
    cols, cell = 20, 22
    rows = math.ceil(disp.shape[1] / cols)
    imgs = []
    for fr in disp:
        im = Image.new("RGB", (cols * cell, rows * cell), (10, 8, 6))
        dr = ImageDraw.Draw(im)
        for i, c in enumerate(fr):
            x, y = (i % cols) * cell, (i // cols) * cell
            dr.ellipse([x + 4, y + 4, x + cell - 4, y + cell - 4], fill=tuple(int(v) for v in c))
        imgs.append(im)
    imgs[0].save(path, save_all=True, append_images=imgs[1:], loop=0,
                 duration=int(round(1000 / fps)))
    print(f"GIF gespeichert: {path}")


# ---------------------------------------------------------------------------
# Twinkly REST-Client (nur requests)
# ---------------------------------------------------------------------------

class TwinklyError(RuntimeError):
    pass


class Twinkly:
    def __init__(self, host: str, timeout: float = 10.0):
        import requests  # erst hier, damit --dry-run ohne requests laeuft
        self._requests = requests
        host = host.strip().rstrip("/")
        if not host.startswith("http"):
            host = "http://" + host
        self.base = host + "/xled/v1"
        self.timeout = timeout
        self.token: str | None = None
        self.session = requests.Session()

    def _check(self, path: str, resp) -> dict:
        try:
            data = resp.json()
        except ValueError:
            raise TwinklyError(f"{path}: HTTP {resp.status_code}, keine JSON-Antwort: "
                               f"{resp.text[:200]!r}")
        if resp.status_code == 401:
            raise TwinklyError(f"{path}: nicht autorisiert (HTTP 401) -- Login fehlgeschlagen/abgelaufen")
        code = data.get("code")
        if code != OK:
            raise TwinklyError(f"{path}: Geraet meldet code={code} (erwartet {OK}), "
                               f"HTTP {resp.status_code}, Antwort: {data}")
        return data

    def _headers(self, extra: dict | None = None) -> dict:
        h = {}
        if self.token:
            h["X-Auth-Token"] = self.token
        if extra:
            h.update(extra)
        return h

    def get(self, path: str) -> dict:
        try:
            r = self.session.get(self.base + path, headers=self._headers(), timeout=self.timeout)
        except self._requests.RequestException as e:
            raise TwinklyError(f"GET {path}: Verbindung fehlgeschlagen: {e}")
        return self._check("GET " + path, r)

    def post(self, path: str, json_body=None, data: bytes | None = None,
             timeout: float | None = None) -> dict:
        extra = {"Content-Type": "application/octet-stream"} if data is not None else None
        try:
            r = self.session.post(self.base + path, json=json_body if data is None else None,
                                  data=data, headers=self._headers(extra),
                                  timeout=timeout or self.timeout)
        except self._requests.RequestException as e:
            raise TwinklyError(f"POST {path}: Verbindung fehlgeschlagen: {e}")
        return self._check("POST " + path, r)

    def login(self) -> None:
        challenge = base64.b64encode(os.urandom(32)).decode()
        d = self.post("/login", {"challenge": challenge})
        self.token = d.get("authentication_token")
        if not self.token:
            raise TwinklyError(f"/login: kein authentication_token in Antwort: {d}")
        self.post("/verify", {"challenge-response": d.get("challenge-response", "")})


# ---------------------------------------------------------------------------
# Kapazitaet
# ---------------------------------------------------------------------------

def free_frames(gestalt: dict, movies: dict, leds: int) -> int | None:
    """Freie Frames (bei `leds` LEDs pro Frame). None, wenn nicht bestimmbar."""
    candidates = []
    if isinstance(movies.get("available_frames"), int):
        candidates.append(movies["available_frames"])
    cap = gestalt.get("movie_capacity") or movies.get("max_capacity")
    if isinstance(cap, int) and cap > 0:
        used_led_frames = sum(int(m.get("frames_number", 0)) * int(m.get("leds_per_frame", leds))
                              for m in movies.get("movies", []))
        candidates.append(cap - math.ceil(used_led_frames / max(leds, 1)))
    return min(candidates) if candidates else None


# ---------------------------------------------------------------------------
# Hauptablauf
# ---------------------------------------------------------------------------

def plan_frames(fps: float, seconds: float, limit: int | None) -> int:
    frames = max(2, int(round(fps * seconds)))
    if limit is not None and frames > limit:
        if limit < max(2, int(fps * 5)):
            raise SystemExit(f"FEHLER: Nur noch {limit} freie Frames auf dem Geraet -- zu wenig "
                             f"(< 5 s). Bitte in der Twinkly-App alte Movies/Effekte loeschen.")
        print(f"HINWEIS: {frames} Frames ({seconds:.1f} s) passen nicht, frei sind {limit}. "
              f"Dauer wird auf {limit / fps:.1f} s ({limit} Frames) reduziert.")
        frames = limit
    return frames


def build(frames: int, leds: int, fps: float, min_factor: float, seed: int | None, rgbw: bool,
          style: str = "ruhig", base_wrgb: tuple[int, ...] | None = None):
    """base_wrgb ueberschreibt BASE_WRGB (Reihenfolge W,R,G,B); bei RGB-Geraeten wird R,G,B daraus genommen."""
    factors = generate_factors(frames, leds, fps, min_factor, seed, style)
    if rgbw:
        base = base_wrgb if base_wrgb is not None else BASE_WRGB
    else:
        base = base_wrgb[1:] if base_wrgb is not None else BASE_RGB
    pixels = factors_to_frames(factors, base)
    return factors, pixels


def write_previews(args, factors, pixels, rgbw, fps):
    if not (args.preview or args.gif):
        return
    if rgbw:
        wrgb = pixels
    else:  # RGB-Geraet: fuer die Vorschau W=0 voranstellen
        wrgb = np.concatenate([np.zeros_like(pixels[..., :1]), pixels], axis=-1)
    if args.preview:
        save_preview(args.preview, wrgb, fps, factors)
    if args.gif:
        save_gif(args.gif, wrgb, fps)


def upload_movie(args) -> None:
    dev = Twinkly(args.host)
    print(f"Verbinde mit {dev.base} ...")
    dev.login()
    print("Login ok.")

    gestalt = dev.get("/gestalt")
    leds = int(gestalt["number_of_led"])
    profile = str(gestalt.get("led_profile", "RGB")).upper()
    rgbw = profile == "RGBW"
    bpl = 4 if rgbw else 3
    if gestalt.get("bytes_per_led") not in (None, bpl):
        raise TwinklyError(f"Unerwartet: bytes_per_led={gestalt.get('bytes_per_led')} bei Profil {profile}")
    print(f"Geraet: {gestalt.get('device_name')} {gestalt.get('product_code')} fw={gestalt.get('fw_family')} "
          f"LEDs={leds} Profil={profile} frame_rate={gestalt.get('frame_rate')} "
          f"movie_capacity={gestalt.get('movie_capacity')} max_movies={gestalt.get('max_movies')}")

    fps = args.fps
    dev_rate = gestalt.get("frame_rate")
    if isinstance(dev_rate, (int, float)) and dev_rate > 0 and fps > dev_rate:
        print(f"HINWEIS: fps {fps} > Geraete-frame_rate {dev_rate:.2f}; reduziere auf {int(dev_rate)}.")
        fps = int(dev_rate)

    movies = dev.get("/movies")
    existing = movies.get("movies", [])
    print(f"Vorhandene Movies ({len(existing)}): " + ", ".join(repr(m.get("name")) for m in existing))
    max_movies = gestalt.get("max_movies")
    if isinstance(max_movies, int) and len(existing) >= max_movies:
        raise TwinklyError(f"Maximal {max_movies} Movies erreicht -- bitte in der App welche loeschen.")
    if any(m.get("name") == args.name for m in existing):
        print(f"WARNUNG: Es gibt schon einen Movie namens {args.name!r}; der neue wird zusaetzlich "
              f"angelegt (alten ggf. in der App loeschen oder --name aendern).")

    limit = free_frames(gestalt, movies, leds)
    print(f"Freie Frames laut Geraet: {limit if limit is not None else 'unbekannt'}")
    frames = plan_frames(fps, args.seconds, limit)

    factors, pixels = build(frames, leds, fps, args.min, args.seed, rgbw, args.stil, args.farbe)
    write_previews(args, factors, pixels, rgbw, fps)
    payload = frames_to_bytes(pixels, rgbw)
    assert len(payload) == frames * leds * bpl

    dev.post("/led/mode", {"mode": "off"})
    uid = str(uuid.uuid4()).upper()
    desc = {
        "name": args.name,
        "unique_id": uid,
        "descriptor_type": "rgbw_raw" if rgbw else "rgb_raw",
        "leds_per_frame": leds,
        "frames_number": frames,
        "fps": fps,
    }
    print(f"Lege Movie an: {desc}")
    new = dev.post("/movies/new", desc)
    movie_id = new.get("id")
    print(f"Lade {len(payload)} Bytes hoch ({frames} Frames x {leds} LEDs x {bpl} Bytes) ...")
    up = dev.post("/movies/full", data=payload, timeout=120)
    if up.get("frames_number") not in (None, frames):
        print(f"WARNUNG: Geraet meldet frames_number={up.get('frames_number')} statt {frames}.")

    if movie_id is None:  # Fallback: id ueber unique_id suchen
        for m in dev.get("/movies").get("movies", []):
            if str(m.get("unique_id", "")).upper() == uid:
                movie_id = m.get("id")
    if movie_id is not None:
        dev.post("/movies/current", {"id": movie_id})
    else:
        print("WARNUNG: Movie-ID unbekannt, kann ihn nicht als aktuellen setzen.")
    dev.post("/led/mode", {"mode": "movie"})
    if not args.keep_brightness:
        dev.post("/led/out/brightness", {"mode": "enabled", "type": "A", "value": 100})
        print("Helligkeit auf 100 % gesetzt.")
    print(f"Fertig: Movie {args.name!r} (id={movie_id}, {frames} Frames, {fps} fps, "
          f"{frames / fps:.1f} s Loop) laeuft.")


def show_info(args) -> None:
    dev = Twinkly(args.host)
    dev.login()
    g = dev.get("/gestalt")
    for k in ("device_name", "product_code", "fw_family", "number_of_led", "led_profile",
              "bytes_per_led", "frame_rate", "movie_capacity", "max_movies"):
        print(f"  {k}: {g.get(k)}")
    m = dev.get("/movies")
    print(f"  available_frames: {m.get('available_frames')}  max_capacity: {m.get('max_capacity')}")
    for mv in m.get("movies", []):
        print(f"  - id={mv.get('id')} {mv.get('name')!r} frames={mv.get('frames_number')} "
              f"leds={mv.get('leds_per_frame')} fps={mv.get('fps')} type={mv.get('descriptor_type')}")
    print(f"  Freie Frames (berechnet): {free_frames(g, m, int(g['number_of_led']))}")
    try:
        print(f"  mode: {dev.get('/led/mode').get('mode')}  "
              f"brightness: {dev.get('/led/out/brightness')}")
    except TwinklyError as e:
        print(f"  ({e})")


def _parse_farbe(text: str) -> tuple[int, int, int, int]:
    try:
        v = tuple(int(x) for x in text.split(","))
    except ValueError:
        raise argparse.ArgumentTypeError("--farbe erwartet vier ganze Zahlen: W,R,G,B")
    if len(v) != 4 or not all(0 <= x <= 255 for x in v):
        raise argparse.ArgumentTypeError("--farbe erwartet genau vier Werte 0..255: W,R,G,B")
    return v


def parse_args(argv=None):
    p = argparse.ArgumentParser(
        description="Ruhiges Kerzenlicht-Movie fuer Twinkly erzeugen und hochladen.")
    p.add_argument("--host", help="IP oder Hostname der Twinkly (z.B. 192.168.178.50 oder "
                                  "twinkly-25ade1.fritz.box)")
    p.add_argument("--name", default=DEFAULT_NAME, help=f"Movie-Name (Default {DEFAULT_NAME!r})")
    p.add_argument("--stil", choices=sorted(STYLES), default="ruhig",
                   help="Flacker-Stil: ruhig (Default), lebendig, kraeftig (Kerze im Luftzug), kraeftig_langsam oder sehr_langsam")
    p.add_argument("--min", type=float, default=None,
                   help=f"minimale Helligkeit 0..1 (Default {DEFAULT_MIN}); kleinere Werte "
                        f"verfaelschen durch 8-Bit-Rundung leicht den Farbton")
    p.add_argument("--fps", type=int, default=DEFAULT_FPS, help=f"Frames/s (Default {DEFAULT_FPS})")
    p.add_argument("--seconds", type=float, default=DEFAULT_SECONDS,
                   help=f"Loop-Dauer in s (Default {DEFAULT_SECONDS:g}; wird ggf. an Speicher angepasst)")
    p.add_argument("--seed", type=int, default=None, help="Zufalls-Seed (reproduzierbar)")
    p.add_argument("--farbe", metavar="W,R,G,B", type=_parse_farbe, default=None,
                   help="Basisfarbe als vier Kanalwerte 0..255 in Reihenfolge W,R,G,B "
                        "(Default: BASE_WRGB, z.B. rot = 0,255,0,0)")
    p.add_argument("--out", metavar="PATH", help="mit --dry-run: Roh-Movie (.bin, W,R,G,B je LED) schreiben")
    p.add_argument("--preview", metavar="PATH", help=".npz mit frames (frames, leds, 4) uint8 WRGB + fps")
    p.add_argument("--gif", metavar="PATH", help="GIF-Vorschau schreiben (erste 100 LEDs, braucht pillow)")
    p.add_argument("--dry-run", "--preview-only", dest="dry_run", action="store_true",
                   help="nur erzeugen/Vorschau, kein Netzwerk")
    p.add_argument("--leds", type=int, default=DEFAULT_LEDS,
                   help=f"LED-Anzahl fuer --dry-run (Default {DEFAULT_LEDS})")
    p.add_argument("--info", action="store_true", help="nur Geraeteinfos + Movie-Liste anzeigen")
    p.add_argument("--keep-brightness", action="store_true",
                   help="Geraete-Helligkeit nicht auf 100 %% setzen")
    a = p.parse_args(argv)
    if not a.dry_run and not a.host:
        p.error("--host ist noetig (ausser bei --dry-run)")
    if a.min is None:
        a.min = STYLES[a.stil]["min"]
    if not 0.0 <= a.min < 1.0:
        p.error("--min muss zwischen 0 und 1 liegen")
    if a.fps < 1 or a.seconds <= 0:
        p.error("--fps und --seconds muessen positiv sein")
    return a


def main(argv=None) -> int:
    args = parse_args(argv)
    try:
        if args.dry_run:
            frames = plan_frames(args.fps, args.seconds, None)
            t0 = time.time()
            factors, pixels = build(frames, args.leds, args.fps, args.min, args.seed, rgbw=True,
                                    style=args.stil, base_wrgb=args.farbe)
            print(f"Erzeugt: {frames} Frames x {args.leds} LEDs @ {args.fps} fps "
                  f"({frames / args.fps:.1f} s) in {time.time() - t0:.1f} s; "
                  f"Helligkeit min {factors.min():.3f} / Mittel {factors.mean():.3f}; "
                  f"{frames * args.leds * 4} Bytes.")
            write_previews(args, factors, pixels, True, args.fps)
            if args.out:
                with open(args.out, "wb") as fh:
                    fh.write(frames_to_bytes(pixels, True))
                print(f"Bin gespeichert: {args.out}")
        elif args.info:
            show_info(args)
        else:
            upload_movie(args)
    except TwinklyError as e:
        print(f"FEHLER: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
