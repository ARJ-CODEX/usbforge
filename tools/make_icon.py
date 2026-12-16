#!/usr/bin/env python3
"""USBForge icon: glossy black frame, gold USB trident, red accent.
Transparent outside the frame, no white anywhere, artwork inset so
launcher masks never crop it."""
from PIL import Image, ImageDraw, ImageFont
import os

ROOT = os.path.join(os.path.dirname(__file__), '..')
S = 4096  # supersample canvas
GOLD = (232, 185, 62, 255)
GOLD_LIGHT = (255, 217, 112, 255)
RED = (224, 35, 46, 255)
RED_LIGHT = (255, 75, 85, 255)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(4))


def draw_icon(size=1024):
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # Frame inset to ~76% so circle/squircle launcher masks never crop it.
    m = int(S * 0.12)
    box = [m, m, S - m, S - m]
    radius = int(S * 0.17)
    # Glossy black vertical gradient inside the frame.
    grad = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grad)
    top, mid, bottom = (38, 38, 46, 255), (14, 14, 18, 255), (5, 5, 7, 255)
    for y in range(m, S - m):
        t = (y - m) / (S - 2 * m)
        color = lerp(top, mid, t * 2) if t < 0.5 else lerp(mid, bottom, (t - 0.5) * 2)
        gd.line([(m, y), (S - m, y)], fill=color)
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, radius=radius, fill=255)
    img.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(img)
    # Gold rim + red lower accent arc.
    rim = int(S * 0.012)
    d.rounded_rectangle(box, radius=radius, outline=GOLD, width=rim)
    inset = int(S * 0.035)
    d.arc([m + inset, m + inset, S - m - inset, S - m - inset],
          start=25, end=155, fill=RED, width=int(S * 0.016))
    # Gloss sweep (dark gold tint, never white).
    gloss = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(gloss).ellipse(
        [int(S * 0.18), int(S * 0.02), int(S * 0.95), int(S * 0.52)],
        fill=(120, 92, 30, 46))
    img.paste(Image.alpha_composite(img, gloss), (0, 0), mask)
    d = ImageDraw.Draw(img)

    cx = S // 2
    stem_w = int(S * 0.045)
    # Central stem.
    d.rounded_rectangle([cx - stem_w // 2, int(S * 0.34), cx + stem_w // 2, int(S * 0.66)],
                        radius=stem_w // 2, fill=GOLD)
    # Arrowhead at top center.
    aw, ah, ay = int(S * 0.075), int(S * 0.11), int(S * 0.225)
    d.polygon([(cx, ay), (cx - aw, ay + ah), (cx + aw, ay + ah)], fill=GOLD_LIGHT)
    # Left branch to a circle terminal.
    lx, ly = int(S * 0.335), int(S * 0.40)
    d.line([(cx, int(S * 0.52)), (lx, int(S * 0.52)), (lx, ly + int(S * 0.03))],
           fill=GOLD, width=stem_w, joint='curve')
    r = int(S * 0.052)
    d.ellipse([lx - r, ly - r, lx + r, ly + r], fill=RED_LIGHT, outline=GOLD, width=int(S * 0.012))
    # Right branch to a square terminal.
    rx, ry = int(S * 0.665), int(S * 0.40)
    d.line([(cx, int(S * 0.44)), (rx, int(S * 0.44)), (rx, ry + int(S * 0.03))],
           fill=GOLD, width=stem_w, joint='curve')
    sq = int(S * 0.048)
    d.rounded_rectangle([rx - sq, ry - sq, rx + sq, ry + sq], radius=int(S * 0.014),
                        fill=GOLD_LIGHT, outline=RED, width=int(S * 0.012))
    # USB plug connector at the bottom of the stem.
    pw, ph, py = int(S * 0.17), int(S * 0.115), int(S * 0.655)
    d.rounded_rectangle([cx - pw // 2, py, cx + pw // 2, py + ph],
                        radius=int(S * 0.02), fill=RED, outline=GOLD_LIGHT, width=int(S * 0.012))
    dot = int(S * 0.018)
    for dx in (-int(S * 0.042), int(S * 0.042)):
        d.ellipse([cx + dx - dot, py + ph // 2 - dot, cx + dx + dot, py + ph // 2 + dot],
                  fill=(10, 10, 12, 255))
    return img.resize((size, size), Image.LANCZOS)


def masked(icon, size, shape):
    img = icon.resize((size, size), Image.LANCZOS)
    mask = Image.new('L', (size * 4, size * 4), 0)
    md = ImageDraw.Draw(mask)
    if shape == 'circle':
        md.ellipse([0, 0, size * 4, size * 4], fill=255)
    elif shape == 'squircle':
        md.rounded_rectangle([0, 0, size * 4, size * 4], radius=int(size * 4 * 0.32), fill=255)
    else:
        md.rectangle([0, 0, size * 4, size * 4], fill=255)
    out = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask.resize((size, size), Image.LANCZOS))
    return out


def contact_sheet(icon):
    sizes = [96, 64, 48, 32]
    shapes = ['none', 'circle', 'squircle']
    cell_w, cell_h = 150, 150
    sheet = Image.new('RGB', (cell_w * len(sizes), cell_h * len(shapes) + 30), (24, 24, 30))
    d = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 16)
    except Exception:
        font = ImageFont.load_default()
    for row, shape in enumerate(shapes):
        for col, size in enumerate(sizes):
            x = col * cell_w + (cell_w - size) // 2
            y = row * cell_h + 24 + (110 - size) // 2
            sheet.paste(masked(icon, size, shape), (x, y), masked(icon, size, shape))
            d.text((col * cell_w + 8, row * cell_h + cell_h - 18),
                   f'{size}px {shape}', fill=(232, 185, 62), font=font)
    return sheet


def main():
    icon = draw_icon(1024)
    icon.save(os.path.join(ROOT, 'icon-1024.png'))
    icon.resize((512, 512), Image.LANCZOS).save(os.path.join(ROOT, 'icon-512.png'))
    icon.resize((192, 192), Image.LANCZOS).save(os.path.join(ROOT, 'icon-192.png'))
    # Maskable: extra padding already present; keep same artwork.
    icon.resize((512, 512), Image.LANCZOS).save(os.path.join(ROOT, 'icon-maskable-512.png'))
    contact_sheet(icon).save(os.path.join(ROOT, 'icon-contact-sheet.png'))
    # Verification: transparent corners, no near-white pixels.
    px = icon.load()
    corners = [px[2, 2][3], px[1021, 2][3], px[2, 1021][3], px[1021, 1021][3]]
    near_white = sum(1 for p in icon.getdata()
                     if p[3] > 10 and p[0] > 242 and p[1] > 242 and p[2] > 242)
    print(f'corners alpha={corners} near_white_pixels={near_white}')
    assert all(a == 0 for a in corners), 'corners must be transparent'
    assert near_white == 0, 'icon must contain no white'


if __name__ == '__main__':
    main()
