#!/usr/bin/env python3
"""Laola Rot: rotes Wellenband laeuft 3x von LED 0 bis LED 399 (72 Frames, 12 fps).

Ausgabe: 20261129_twinkly_laola_rot.bin (72*400*4 Bytes, Reihenfolge W,R,G,B je LED)
         20261129_twinkly_laola_vorschau.gif (4 Zeilen a 100 LEDs, Kabelreihenfolge)
Aufruf:  python3 -B 20261129_twinkly_laola.py
"""
import os
import numpy as np

LEDS = 400
FPS = 12
import sys
LANGSAM = "--langsam" in sys.argv
PASSES = 4 if LANGSAM else 3
FRAMES_PER_PASS = 48 if LANGSAM else 24     # 4.0 s bzw. 2.0 s pro Durchlauf
FRAMES = PASSES * FRAMES_PER_PASS            # 192 bzw. 72
WIDTH = 80.0 if LANGSAM else 60.0            # Bandbreite in LEDs (Raised-Cosine)
BG = np.round(np.array([255, 60, 20, 0]) * 0.20)   # WRGB Hintergrund
RED = np.array([0, 255, 0, 0], dtype=float)         # WRGB Band

HERE = os.path.dirname(os.path.abspath(__file__))
_SUF = "_langsam" if LANGSAM else ""
BIN = os.path.join(HERE, "20261129_twinkly_laola_rot%s.bin" % _SUF)
GIF = os.path.join(HERE, "20261129_twinkly_laola%s_vorschau.gif" % _SUF)


def make_frames() -> np.ndarray:
    half = WIDTH / 2
    x = np.arange(LEDS, dtype=float)
    # Bandmitte laeuft von -half (Frame 1) bis LEDS-1+half (Frame 22); Frame 0 und 23
    # liegen eine Schrittweite davor/dahinter -> erstes und letztes Frame jedes Durchgangs
    # zeigen nur Hintergrund.
    step = (LEDS - 1 + WIDTH) / (FRAMES_PER_PASS - 3)
    one = np.zeros((FRAMES_PER_PASS, LEDS, 4))
    for k in range(FRAMES_PER_PASS):
        c = -half + (k - 1) * step
        d = np.abs(x - c)
        p = np.where(d < half, 0.5 * (1 + np.cos(np.pi * d / half)), 0.0)[:, None]
        one[k] = BG[None, :] * (1 - p) + RED[None, :] * p
    frames = np.tile(one, (PASSES, 1, 1))
    return np.clip(np.round(frames), 0, 255).astype(np.uint8)   # (FRAMES, 400, WRGB)


def to_bytes(frames_wrgb: np.ndarray) -> bytes:
    # Rohbytes pro LED: W,R,G,B (identisch zu RGBW_BYTE_ORDER im Kerzen-Skript)
    return np.ascontiguousarray(frames_wrgb, dtype=np.uint8).tobytes()


def save_gif(frames: np.ndarray) -> bool:
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        print("Pillow fehlt - keine Vorschau-GIF.")
        return False
    rows, per_row, pitch, dot, pad = 4, 100, 10, 8, 10
    w, h = per_row * pitch + 2 * pad, rows * pitch * 2 + 2 * pad
    imgs = []
    wcol = np.array([255, 200, 150], dtype=float) / 255.0
    for f in frames:
        rgb = np.clip(f[:, 1:4].astype(float) + f[:, 0:1].astype(float) * wcol[None, :], 0, 255).astype(int)
        im = Image.new("RGB", (w, h), (10, 10, 12))
        dr = ImageDraw.Draw(im)
        for i in range(LEDS):
            r, c = divmod(i, per_row)
            x = pad + c * pitch + (pitch - dot) // 2
            y = pad + r * pitch * 2 + (pitch - dot) // 2
            dr.ellipse([x, y, x + dot - 1, y + dot - 1], fill=tuple(int(v) for v in rgb[i]))
        imgs.append(im)
    imgs[0].save(GIF, save_all=True, append_images=imgs[1:], duration=int(round(1000 / FPS)), loop=0)
    return True


def main() -> None:
    frames = make_frames()
    data = to_bytes(frames)
    with open(BIN, "wb") as fh:
        fh.write(data)
    size = os.path.getsize(BIN)
    expected = FRAMES * LEDS * 4
    assert size == expected, (size, expected)
    gif_ok = save_gif(frames)
    peak = frames[:, :, 1].max(axis=1)
    print(f"Laola Rot: {FRAMES} Frames, {LEDS} LEDs, {FPS} fps ({FRAMES / FPS:.1f} s), "
          f"{size} Bytes ok, Hintergrund WRGB={tuple(int(v) for v in BG)}, "
          f"leere Frames: {int((peak == BG[1]).sum())}, GIF: {'ja' if gif_ok else 'nein'}")


if __name__ == "__main__":
    main()
