#!/usr/bin/env python3
"""Draw the launcher icon set from code so the APK never ships a placeholder.

The mark is a waveform inside a rounded square, matching the app's dark theme
(#15161c) and its accent blue. Adaptive icons get a separate foreground layer
with the mark kept inside the 66% safe zone so no launcher crops it.
"""
import os
from PIL import Image, ImageDraw

BG = (21, 22, 28, 255)
ACCENT = (98, 156, 255, 255)
ACCENT_SOFT = (98, 156, 255, 160)
OUT = os.path.join(os.path.dirname(__file__), '..', 'app', 'src', 'main', 'res')

# Densities: icon px size for legacy square/round icons.
DENSITIES = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}


def draw_mark(img, size, scale=1.0):
    """Waveform bars + a small play triangle, centred."""
    d = ImageDraw.Draw(img)
    s = size
    cx, cy = s / 2, s / 2
    unit = s / 48.0 * scale
    # Five bars of a waveform, symmetric.
    heights = [8, 16, 24, 14, 9]
    gap = 5.0 * unit
    total = gap * (len(heights) - 1)
    x = cx - total / 2
    for i, h in enumerate(heights):
        half = h * unit / 2
        w = 3.4 * unit
        d.rounded_rectangle([x - w / 2, cy - half, x + w / 2, cy + half], radius=w / 2, fill=ACCENT)
        x += gap
    return img


def rounded_mask(size, radius_ratio=0.22):
    mask = Image.new('L', (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size * 4 - 1, size * 4 - 1], radius=int(size * 4 * radius_ratio), fill=255)
    return mask.resize((size, size), Image.LANCZOS)


for density, px in DENSITIES.items():
    folder = os.path.join(OUT, f'mipmap-{density}')
    os.makedirs(folder, exist_ok=True)

    # Legacy square icon: full-bleed background, small corner rounding.
    base = Image.new('RGBA', (px * 4, px * 4), BG)
    draw_mark(base, px * 4)
    base = base.resize((px, px), Image.LANCZOS)
    base.putalpha(rounded_mask(px, 0.20))
    base.save(os.path.join(folder, 'ic_launcher.png'))

    # Round icon.
    rnd = Image.new('RGBA', (px * 4, px * 4), BG)
    draw_mark(rnd, px * 4)
    rnd = rnd.resize((px, px), Image.LANCZOS)
    mask = Image.new('L', (px * 4, px * 4), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, px * 4 - 1, px * 4 - 1], fill=255)
    rnd.putalpha(mask.resize((px, px), Image.LANCZOS))
    rnd.save(os.path.join(folder, 'ic_launcher_round.png'))

    # Adaptive foreground: transparent, mark scaled into the 66% safe zone.
    fg_size = px * 2  # adaptive layers are 108dp, i.e. 1.5x the 48dp legacy asset
    fg = Image.new('RGBA', (fg_size, fg_size), (0, 0, 0, 0))
    draw_mark(fg, fg_size, scale=0.62)
    fg.save(os.path.join(folder, 'ic_launcher_foreground.png'))

# Adaptive background colour is a flat colour resource, written here so the
# palette has exactly one source of truth.
color_dir = os.path.join(OUT, 'values')
os.makedirs(color_dir, exist_ok=True)
with open(os.path.join(color_dir, 'ic_launcher_background.xml'), 'w') as f:
    f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
            '    <color name="ic_launcher_background">#15161C</color>\n</resources>\n')
print('icons written to', OUT)
