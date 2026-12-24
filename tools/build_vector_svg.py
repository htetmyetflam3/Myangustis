#!/usr/bin/env python3
"""
Hand-built vector redraw of original/happy-new-year-party.jpg -> assets/happy-new-year-party.svg

This is NOT an auto-trace (no potrace/vtracer) and contains no embedded raster.
Every pixel effect from the JPG is re-expressed as native SVG:

  pixel blur / soft glow ....... <filter> feGaussianBlur + feMerge (moon halo, glowing lettering)
  burned / darkened edges ...... radialGradient vignette overlay ("color-burn" replacement)
  JPEG colour banding .......... smooth linear/radial gradients (sky, snow, moon, baubles)
  blurry lettering ............. script lettering rebuilt as clean glyph outline <path>s
  noise / compression artefacts  removed; stars, snowflakes, trees are crisp geometric shapes

Dependencies (build-time only): fonttools, uharfbuzz, pillow (fonts in assets/fonts/).
Output SVG has zero build dependencies: lettering is outlined paths, logos are plain
<text> with generic font stacks.
"""
import math, random, io, os
import uharfbuzz as hb
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "assets", "happy-new-year-party.svg")
RNG = random.Random(20261224)          # deterministic star / tree scatter
W, H = 931, 792

# ---------------------------------------------------------------- text -> outlines
def load_font(rel):
    tt = TTFont(os.path.join(ROOT, rel))
    tt.flavor = None
    buf = io.BytesIO(); tt.save(buf)
    font = hb.Font(hb.Face(buf.getvalue()))
    return tt, font

FONTS = {
    "script": load_font("assets/fonts/great-vibes-latin-400-normal.woff"),
    "bold":   load_font("assets/fonts/poppins-latin-800-normal.woff"),
}

def outlined_text(text, kind, size, cx, baseline, tracking=0.0, fill="#ffffff", extra=""):
    """Shape with HarfBuzz (real kerning/ligatures), emit one outline <path> per glyph."""
    tt, font = FONTS[kind]
    upem = tt["head"].unitsPerEm
    gs = tt.getGlyphSet()
    buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
    hb.shape(font, buf)
    infos, pos = buf.glyph_infos, buf.glyph_positions
    scale = size / upem
    total = sum(p.x_advance for p in pos) * scale + tracking * max(0, len(pos) - 1)
    x = cx - total / 2
    parts = []
    for info, p in zip(infos, pos):
        name = tt.getGlyphName(info.codepoint)
        pen = SVGPathPen(gs)
        gs[name].draw(pen)
        d = pen.getCommands()
        if d:
            gx, gy = x + p.x_offset * scale, baseline - p.y_offset * scale
            parts.append(f'<path transform="translate({gx:.2f} {gy:.2f}) scale({scale:.5f} {-scale:.5f})" d="{d}"/>')
        x += p.x_advance * scale + tracking
    return f'<g fill="{fill}" {extra}>' + "".join(parts) + "</g>"

# ---------------------------------------------------------------- helpers
def flake_def():
    """6-arm snowflake, radius 50, drawn once in <defs> and reused with <use>."""
    arms = []
    for a in range(0, 360, 60):
        arms.append(f'<g transform="rotate({a})">'
                    f'<path d="M0 0 V-48 M0 -26 L-13 -38 M0 -26 L13 -38 M0 -38 L-9 -47 M0 -38 L9 -47"/></g>')
    return ('<g id="flake" fill="none" stroke="currentColor" stroke-width="3.2" '
            'stroke-linecap="round">' + "".join(arms) + "</g>")

def pine(x, base_y, h, wdt):
    """One tiered pine silhouette as path commands (apex -> tiers -> base)."""
    tiers, pts = 4, [f"M{x:.0f} {base_y-h:.0f}"]
    for i in range(tiers):
        ty = base_y - h + (i + 1) * (h / tiers)
        tw = wdt * (0.35 + 0.65 * i / (tiers - 1)) / 2
        drop = h * 0.10
        pts.append(f"L{x+tw:.0f} {ty-drop:.0f} L{x+tw*0.55:.0f} {ty-drop*0.2:.0f}")
    pts.append(f"L{x+wdt/2:.0f} {base_y:.0f} L{x-wdt/2:.0f} {base_y:.0f}")
    for i in reversed(range(tiers)):
        ty = base_y - h + (i + 1) * (h / tiers)
        tw = wdt * (0.35 + 0.65 * i / (tiers - 1)) / 2
        drop = h * 0.10
        pts.append(f"L{x-tw*0.55:.0f} {ty-drop*0.2:.0f} L{x-tw:.0f} {ty-drop:.0f}")
    return " ".join(pts) + " Z"

def forest(base_y, hmin, hmax, wmin, wmax, spacing):
    d, x = [], -10
    while x < W + 20:
        d.append(pine(x, base_y, RNG.uniform(hmin, hmax), RNG.uniform(wmin, wmax)))
        x += RNG.uniform(spacing * 0.6, spacing * 1.25)
    return f'<path d="{" ".join(d)}"/>'

def bare_tree(bx, by, height, seed):
    """Recursive winter-bare tree: tapered branch strokes (vector, not traced)."""
    r = random.Random(seed); segs = []
    def grow(x, y, ang, length, width, depth):
        x2, y2 = x + math.cos(ang) * length, y + math.sin(ang) * length
        segs.append((width, x, y, x2, y2))
        if depth == 0: return
        for da, f in ((-0.42, 0.72), (0.10, 0.80), (0.42, 0.68)):
            if r.random() < 0.12: continue
            grow(x2, y2, ang + da + r.uniform(-0.12, 0.12), length * f * r.uniform(0.85, 1.05),
                 max(0.8, width * 0.62), depth - 1)
    grow(bx, by, -math.pi / 2, height * 0.30, 6.5, 5)
    byw = {}
    for w_, x, y, x2, y2 in segs: byw.setdefault(round(w_), []).append(f"M{x:.0f} {y:.0f}L{x2:.0f} {y2:.0f}")
    return "".join(f'<path d="{"".join(v)}" stroke-width="{k}"/>' for k, v in sorted(byw.items(), reverse=True))

def gift(x, y, w, h, body, ribbon, bow, pattern=""):
    bowpath = (f'<g transform="translate({x+w/2:.0f} {y})" fill="{bow}">'
               '<ellipse cx="-8" cy="-3" rx="9" ry="5" transform="rotate(-28)"/>'
               '<ellipse cx="8" cy="-3" rx="9" ry="5" transform="rotate(28)"/>'
               '<ellipse cx="-4" cy="-9" rx="7" ry="4.5" transform="rotate(-55)"/>'
               '<ellipse cx="4" cy="-9" rx="7" ry="4.5" transform="rotate(55)"/>'
               '<circle r="3.4"/></g>')
    return (f'<g><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="3" fill="{body}"/>'
            f'<rect x="{x+w/2-4}" y="{y}" width="8" height="{h}" fill="{ribbon}"/>'
            f'<rect x="{x}" y="{y+h/2-3}" width="{w}" height="6" fill="{ribbon}" opacity=".85"/>'
            f'{pattern}{bowpath}</g>')

# ---------------------------------------------------------------- reindeer (reused x4)
REINDEER = """
<g id="reindeer" fill="#12264f">
  <path d="M-28 8 C-18 -4 2 -9 18 -6 C24 -5 26 1 21 6 C10 14 -12 16 -24 13 C-29 12 -30 10 -28 8Z"/><!-- deep-chested body, leaping -->
  <path d="M14 -8 C18 -17 25 -24 32 -25 L40 -21 L47 -15 C48 -11 44 -8 38 -9 L29 -5 C23 -3 17 -3 14 -8Z"/><!-- arched neck + head -->
  <path d="M28 -20 L20 -15 L28 -12Z"/><!-- ear -->
  <g fill="none" stroke="#12264f" stroke-linecap="round" stroke-linejoin="round">
    <path d="M-27 5 C-32 2 -34 -3 -33 -8" stroke-width="3.8"/><!-- tail -->
    <path d="M-20 9 C-27 14 -33 19 -38 25 C-36 28 -33 29 -30 28" stroke-width="4.2"/><!-- hind leg with hock bend -->
    <path d="M-25 5 C-33 9 -41 13 -48 15 L-51 11" stroke-width="4.2"/><!-- hind leg trailing -->
    <path d="M17 4 C23 9 28 11 33 12 C31 15 28 17 24 17" stroke-width="4.2"/><!-- front leg folded -->
    <path d="M12 7 C17 11 21 14 24 15 C22 18 19 19 15 18" stroke-width="4.2"/>
    <path d="M33 -24 C31 -33 26 -41 18 -47 M29 -32 L22 -41 M24 -38 L17 -46 M31 -29 L35 -37" stroke-width="2.8"/><!-- antler 1: fan of upward tines -->
    <path d="M38 -23 C37 -32 33 -39 26 -45 M34 -33 L28 -41 M37 -27 L41 -34" stroke-width="2.4"/><!-- antler 2 -->
  </g>
</g>
"""

SLEIGH = """
<g id="sleigh" fill="#12264f">
  <path d="M-38 -6 C-47 -14 -45 -27 -36 -29 C-28 -30 -24 -24 -27 -19 C-23 -14 -24 -7 -29 -8 C-26 -4 -30 -1 -38 -6Z"/><!-- gift sack -->
  <path d="M-26 -6 C-24 -20 -9 -27 3 -21 C12 -17 13 -5 4 1 L-16 3 C-23 1 -27 -1 -26 -6Z"/><!-- Santa body -->
  <circle cx="1" cy="-24" r="6.5"/><!-- head (merges into body) -->
  <path d="M-3 -27 C-11 -32 -20 -33 -26 -29 C-20 -26 -12 -25 -5 -21 C-2 -24 -1 -26 -3 -27Z"/><!-- floppy hat -->
  <circle cx="-27" cy="-29" r="2.8"/><!-- pom-pom -->
  <path d="M5 -21 C12 -17 12 -9 6 -7 C3 -12 3 -17 5 -21Z"/><!-- beard -->
  <path d="M-42 -2 C-44 14 -32 28 -12 32 L18 30 C30 22 34 8 28 -4 C24 -11 15 -10 16 -2 C17 5 12 9 4 8 L-22 4 C-33 2 -40 1 -42 -2Z"/><!-- sleigh body -->
  <g fill="none" stroke="#12264f" stroke-linecap="round">
    <path d="M33 33 C44 29 47 18 40 13 C34 9 29 14 32 19" stroke-width="3.4"/><!-- front curl -->
    <path d="M8 -12 L23 -10" stroke-width="3.4"/><!-- arm holding reins -->
    <path d="M-44 36 C-20 47 20 47 36 36 C44 29 42 20 34 20 C28 20 27 26 31 29" stroke-width="3.6"/><!-- runner -->
    <path d="M-26 32 L-28 41 M2 32 L2 44 M24 28 L30 38" stroke-width="3"/>
  </g>
</g>"""

# ---------------------------------------------------------------- scene
S = []
S.append(f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}"
  role="img" aria-labelledby="t d">
<title id="t">Happy New Year and Staff Party — vector illustration</title>
<desc id="d">Night-sky poster redrawn as clean vector artwork: glowing full moon with Santa's
sleigh silhouetted across it, script Happy New Year / Staff Party lettering, two snowmen
with gifts and baubles in the snow, pine forest and sponsor logos along the top.
Pixel blur, soft glow and burned-edge (color-burn) effects from the source JPG are
rebuilt as native SVG gradients and feGaussianBlur filters; no raster pixels are embedded.</desc>
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#42679c"/><stop offset=".28" stop-color="#244271"/>
    <stop offset=".58" stop-color="#132a55"/><stop offset=".82" stop-color="#0a1c40"/>
    <stop offset="1" stop-color="#071636"/>
  </linearGradient>
  <radialGradient id="moonHalo" cx=".5" cy=".5" r=".5">
    <stop offset="0" stop-color="#ffffff" stop-opacity=".85"/>
    <stop offset=".45" stop-color="#dfe9ff" stop-opacity=".38"/>
    <stop offset="1" stop-color="#dfe9ff" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="moon" cx=".38" cy=".32" r=".85">
    <stop offset="0" stop-color="#ffffff"/><stop offset=".55" stop-color="#f6f8fb"/>
    <stop offset=".85" stop-color="#e3e8f1"/><stop offset="1" stop-color="#cbd5e4"/>
  </radialGradient>
  <linearGradient id="snow" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#ffffff"/><stop offset=".45" stop-color="#edf2fa"/>
    <stop offset="1" stop-color="#cfdef2"/>
  </linearGradient>
  <radialGradient id="snowman" cx=".4" cy=".35" r=".9">
    <stop offset="0" stop-color="#ffffff"/><stop offset=".7" stop-color="#f4f8fd"/>
    <stop offset="1" stop-color="#d5e2f2"/>
  </radialGradient>
  <!-- colour-burn replacement: smooth radial vignette instead of burned-in pixel edges -->
  <radialGradient id="vignette" cx=".5" cy=".44" r=".78">
    <stop offset="0" stop-color="#01041a" stop-opacity="0"/>
    <stop offset=".55" stop-color="#01041a" stop-opacity="0"/>
    <stop offset=".82" stop-color="#01041a" stop-opacity=".28"/>
    <stop offset="1" stop-color="#01041a" stop-opacity=".62"/>
  </radialGradient>
  <linearGradient id="mtg" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#2b7de0"/><stop offset=".55" stop-color="#7b4fd6"/>
    <stop offset="1" stop-color="#d94f9e"/>
  </linearGradient>
  <linearGradient id="orbit" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#2fb6e8"/><stop offset=".5" stop-color="#35c48d"/>
    <stop offset=".8" stop-color="#f2c418"/><stop offset="1" stop-color="#e8622a"/>
  </linearGradient>
  <radialGradient id="baubleBlue" cx=".34" cy=".3" r=".85">
    <stop offset="0" stop-color="#bfe6ff"/><stop offset=".35" stop-color="#3d9be8"/>
    <stop offset=".75" stop-color="#1463c4"/><stop offset="1" stop-color="#0a3d8c"/>
  </radialGradient>
  <radialGradient id="baubleRed" cx=".34" cy=".3" r=".85">
    <stop offset="0" stop-color="#ffc9c9"/><stop offset=".4" stop-color="#f0645a"/>
    <stop offset="1" stop-color="#b02318"/>
  </radialGradient>
  <!-- pixel-blur replacements: live SVG glow filters -->
  <filter id="moonGlow" x="-45%" y="-45%" width="190%" height="190%">
    <feGaussianBlur stdDeviation="7" result="b"/>
    <feFlood flood-color="#eaf2ff" result="c"/>
    <feComposite in="c" in2="b" operator="in" result="g"/>
    <feMerge><feMergeNode in="g"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
  <filter id="textGlow" x="-25%" y="-45%" width="150%" height="190%">
    <feGaussianBlur stdDeviation="4.5" result="b1"/>
    <feGaussianBlur stdDeviation="9" in="SourceGraphic" result="b2"/>
    <feMerge><feMergeNode in="b2"/><feMergeNode in="b1"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
  <filter id="soft6" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="6"/></filter>
  <filter id="soft3" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3"/></filter>
  {flake_def()}
  {REINDEER}
  {SLEIGH}
</defs>
<rect width="{W}" height="{H}" fill="url(#sky)"/>
""")

# aurora ribbons (soft vector washes, blurred by filter -- the clean version of the JPG smear)
S.append("""<g filter="url(#soft6)" opacity=".5">
  <path d="M560 20 C680 70 800 110 931 120 L931 60 C810 30 680 -10 560 -18 Z" fill="#3fbfae" opacity=".16"/>
  <path d="M620 0 C740 55 840 85 931 88 L931 108 C830 100 720 60 620 24 Z" fill="#7a6fd0" opacity=".13"/>
</g>""")

# stars
stars = []
for _ in range(230):
    x, y = RNG.uniform(0, W), RNG.uniform(0, 640) ** 1.25 / 640 * 640
    y = RNG.uniform(0, 620)
    r = RNG.uniform(.7, 2.1)
    stars.append(f'<circle cx="{x:.0f}" cy="{y:.0f}" r="{r:.1f}" fill="#fff" opacity="{RNG.uniform(.3,1):.2f}"/>')
for _ in range(16):  # sparkle stars
    x, y, r = RNG.uniform(20, 910), RNG.uniform(15, 520), RNG.uniform(4, 8)
    stars.append(f'<path d="M{x:.0f} {y-r:.0f} L{x+r*.28:.0f} {y-r*.28:.0f} L{x+r:.0f} {y:.0f} '
                 f'L{x+r*.28:.0f} {y+r*.28:.0f} L{x:.0f} {y+r:.0f} L{x-r*.28:.0f} {y+r*.28:.0f} '
                 f'L{x-r:.0f} {y:.0f} L{x-r*.28:.0f} {y-r*.28:.0f} Z" fill="#fff" opacity=".85"/>')
S.append('<g id="stars">' + "".join(stars) + "</g>")

# feature snowflakes (reused <use> of the single flake def)
S.append("""<g id="snowflakes">
  <use href="#flake" transform="translate(885 150) scale(1.45)" color="#6f9fe0" opacity=".5"/>
  <use href="#flake" transform="translate(692 138) scale(.62)" color="#7ea6e6" opacity=".65"/>
  <use href="#flake" transform="translate(-6 292) scale(1.0)" color="#6f9fe0" opacity=".45"/>
  <use href="#flake" transform="translate(24 300) scale(.4)" color="#9db9ea" opacity=".6"/>
</g>""")

# pine forest (back row lighter, front row darker — layered vector silhouettes)
S.append(f'<g id="forest-back" fill="#162f5e" opacity=".5">{forest(678, 120, 200, 26, 44, 46)}</g>')
S.append(f'<g id="forest-front" fill="#0d2247" opacity=".55">{forest(686, 70, 140, 22, 38, 44)}</g>')

# snow ground + drift shading
S.append("""<g id="snow-ground">
  <path d="M0 668 C150 648 260 672 420 660 C590 648 720 668 931 652 L931 792 L0 792 Z" fill="url(#snow)"/>
  <g fill="#b9cfe8" opacity=".5" filter="url(#soft6)">
    <path d="M40 706 C220 690 380 712 560 700 C420 726 200 728 40 718 Z"/>
    <path d="M520 742 C680 728 820 746 931 738 L931 772 C800 778 640 764 520 756 Z"/>
  </g>
  <path d="M0 690 C200 672 420 692 640 680 M120 748 C340 732 560 752 760 740" fill="none"
        stroke="#c3d5ec" stroke-width="3" opacity=".6" stroke-linecap="round"/>
</g>""")

# bare winter trees, left foreground
S.append('<g id="bare-trees" fill="none" stroke="#5b3b26" stroke-linecap="round">'
         + bare_tree(95, 714, 185, 11) + bare_tree(149, 726, 150, 23) + bare_tree(52, 748, 95, 37)
         + "</g>")

# ---------------------------------------------------------------- moon + sleigh
deer = "".join(
    f'<use href="#reindeer" transform="translate({x} {y}) rotate({r}) scale({s})"/>' for x, y, r, s in
    [(70, 24, -3, .9), (128, 8, -4, .95), (180, -8, -5, 1.0), (228, -2, -2, .93)])
S.append(f"""<g id="moon-and-sleigh">
  <circle cx="452" cy="168" r="172" fill="url(#moonHalo)"/>
  <circle cx="452" cy="168" r="110" fill="url(#moon)" filter="url(#moonGlow)"/>
  <g fill="#dde3ee">
    <circle cx="400" cy="205" r="34"/><circle cx="438" cy="118" r="21"/>
    <circle cx="472" cy="106" r="10"/><circle cx="516" cy="152" r="17"/>
    <circle cx="498" cy="175" r="6"/><circle cx="380" cy="245" r="11"/>
    <circle cx="412" cy="262" r="7"/><circle cx="500" cy="232" r="13"/>
    <circle cx="440" cy="268" r="17"/><circle cx="372" cy="150" r="7"/>
  </g>
  <path d="M380 250 C430 278 500 278 548 246 C520 282 430 292 380 250Z" fill="#d3dce9" opacity=".55" filter="url(#soft3)"/>
  <g id="santa-flight" transform="translate(376 194) scale(.75)">
    <g fill="none" stroke="#12264f" stroke-width="1.5" opacity=".9">
      <path d="M20 -9 C48 0 70 16 89 26"/>
      <path d="M20 -11 C66 -6 114 2 148 10"/>
      <path d="M20 -8 C76 -8 140 -6 201 -5"/>
      <path d="M20 -12 C88 -12 168 -6 248 0"/>
    </g>
    {deer}
    <use href="#sleigh"/>
  </g>
</g>""")

# ---------------------------------------------------------------- sponsor logos (top row, redrawn type)
S.append("""<g id="logos">
  <g font-family="Arial, Helvetica, sans-serif">
    <text x="16" y="52" font-size="35" font-weight="900" letter-spacing="1" fill="url(#mtg)">MTG</text>
    <g fill="#e0498f"><rect x="99" y="20" width="5" height="5"/><rect x="107" y="27" width="4" height="4"/><rect x="100" y="31" width="3.4" height="3.4"/></g>
    <text x="17" y="66" font-size="8" fill="#c9d5ea" letter-spacing=".4">Myanmar Technology Gateway</text>
  </g>
  <g font-family="Arial, Helvetica, sans-serif" font-weight="900" font-style="italic">
    <ellipse cx="324" cy="42" rx="79" ry="16" transform="rotate(-8 324 42)" fill="none" stroke="url(#orbit)" stroke-width="2.6" opacity=".9"/>
    <text x="252" y="55" font-size="32" letter-spacing="1">
      <tspan fill="#f7c948">M</tspan><tspan fill="#3fae4a">T</tspan><tspan fill="#e23b3b">G</tspan><tspan fill="#3fae4a">D</tspan><tspan fill="#f7c948">C</tspan>
    </text>
  </g>
  <g font-family="Georgia, 'Times New Roman', serif">
    <path d="M632 8 L636 22 L650 26 L636 30 L632 44 L628 30 L614 26 L628 22 Z" fill="#ef7229"/>
    <text x="588" y="72" font-size="37" font-weight="700" fill="#ef7229" letter-spacing="1">Loyar</text>
  </g>
  <g id="logo-amuze">
    <rect x="856" y="12" width="63" height="63" rx="13" fill="#ffd91a"/>
    <g fill="#111">
      <path d="M864 52 C860 40 868 28 882 24 C894 21 906 26 910 34 L918 38 C911 40 905 40 901 42 C903 50 897 57 887 58 C876 59 867 57 864 52Z"/>
      <path d="M886 25 L893 15 L896 27Z"/><!-- dorsal fin -->
      <path d="M867 42 L855 27 L863 30 L861 20 L870 33 C873 38 872 41 867 42Z"/><!-- tail fluke -->
      <path d="M888 48 L897 55 L886 55Z"/><!-- pectoral fin -->
    </g>
    <circle cx="904" cy="34" r="1.8" fill="#ffd91a"/>
""")
S.append(outlined_text("Amuze", "script", 16, 888, 70, fill="#111"))
S.append('<path d="M866 58 C862 62 864 66 868 65 C865 68 868 71 871 69" fill="none" stroke="#111" stroke-width="2" stroke-linecap="round"/></g></g>')

# ---------------------------------------------------------------- main lettering (outlined paths + SVG glow)
S.append('<g id="lettering" filter="url(#textGlow)" fill="#ffffff">')
S.append('<g transform="rotate(-6 430 400)">')
S.append(outlined_text("Happy New Year", "script", 84, 428, 406))
S.append(outlined_text("&", "script", 68, 400, 474))
S.append(outlined_text("Staff", "bold", 38, 535, 488, tracking=1.5))
S.append(outlined_text("Party", "script", 130, 462, 600))
S.append("</g></g>")

# ---------------------------------------------------------------- snowmen
S.append("""<g id="snowmen">
  <ellipse cx="722" cy="734" rx="72" ry="13" fill="#b9cfe8" opacity=".55" filter="url(#soft3)"/>
  <ellipse cx="838" cy="734" rx="84" ry="14" fill="#b9cfe8" opacity=".55" filter="url(#soft3)"/>
  <!-- small snowman: pink polka-dot hat, orange scarf -->
  <g id="snowman-small">
    <path d="M700 676 L664 638 M696 656 L668 646 M754 690 L772 714" stroke="#7a4a28" stroke-width="4.5" stroke-linecap="round" fill="none"/>
    <path d="M664 638 L650 624 M664 638 L676 622" stroke="#7a4a28" stroke-width="3" stroke-linecap="round"/>
    <ellipse cx="722" cy="692" rx="44" ry="46" fill="url(#snowman)" stroke="#b7cde8" stroke-width="1.6"/>
    <circle cx="722" cy="624" r="32" fill="url(#snowman)" stroke="#b7cde8" stroke-width="1.6"/>
    <g transform="rotate(-8 725 594)">
      <path d="M701 594 L706 552 L744 552 L749 594Z" fill="#e58a96"/>
      <ellipse cx="725" cy="594" rx="31" ry="8" fill="#e58a96"/>
      <ellipse cx="725" cy="552" rx="20" ry="6" fill="#efa2ac"/>
      <g fill="#c84a5c"><circle cx="716" cy="568" r="4"/><circle cx="732" cy="564" r="4.4"/><circle cx="723" cy="580" r="4"/><circle cx="714" cy="588" r="3.4"/><circle cx="734" cy="586" r="3.6"/></g>
    </g>
    <path d="M692 652 C714 642 740 642 758 652 C756 664 742 671 725 671 C708 671 694 664 692 652Z" fill="#f5a623"/>
    <path d="M746 662 h18 l2 52 q0 6 -6 6 h-9 q-5 0 -5 -6 Z" fill="#f5a623"/>
    <path d="M722 628 L714 642 L729 639Z" fill="#e85d1f"/>
    <circle cx="712" cy="620" r="2.8" fill="#222"/><circle cx="734" cy="620" r="2.8" fill="#222"/>
    <path d="M706 634 C716 644 732 644 742 632" fill="none" stroke="#444" stroke-width="1.8" stroke-linecap="round"/>
    <circle cx="700" cy="632" r="6" fill="#f6a09a" opacity=".55"/><circle cx="746" cy="630" r="6" fill="#f6a09a" opacity=".55"/>
  </g>
  <!-- large snowman: grey top hat, striped scarf trailing right -->
  <g id="snowman-large">
    <path d="M812 650 L768 582 M804 670 L762 726" stroke="#7a4a28" stroke-width="4.5" stroke-linecap="round" fill="none"/>
    <path d="M768 582 L754 568 M768 582 L782 568" stroke="#7a4a28" stroke-width="3" stroke-linecap="round"/>
    <path d="M876 638 L910 594 M902 606 L918 600" stroke="#7a4a28" stroke-width="4.5" stroke-linecap="round" fill="none"/>
    <ellipse cx="838" cy="696" rx="54" ry="52" fill="url(#snowman)" stroke="#b7cde8" stroke-width="1.6"/>
    <ellipse cx="838" cy="642" rx="46" ry="42" fill="url(#snowman)" stroke="#b7cde8" stroke-width="1.6"/>
    <circle cx="838" cy="584" r="37" fill="url(#snowman)" stroke="#b7cde8" stroke-width="1.6"/>
    <g transform="rotate(8 841 556)">
      <path d="M815 556 L822 512 L862 512 L868 556Z" fill="#4a5560"/>
      <ellipse cx="842" cy="556" rx="35" ry="8" fill="#3d454f"/>
      <ellipse cx="842" cy="512" rx="21" ry="5" fill="#5a6672"/>
    </g>
    <path d="M802 614 C826 602 858 602 878 614 C876 628 858 636 841 636 C822 636 804 628 802 614Z" fill="#4f9a94"/>
    <g stroke="#7d5f86" stroke-width="6" opacity=".85" fill="none">
      <path d="M817 609 C816 617 816 622 818 629 M835 606 C834 615 834 622 836 630 M853 606 C854 615 854 622 852 630 M869 609 C870 617 870 622 868 629"/>
    </g>
    <path d="M876 620 C898 628 912 642 916 658 C910 672 896 674 884 666 C893 656 891 644 878 640Z" fill="#4f9a94"/>
    <g stroke="#7d5f86" stroke-width="5.5" opacity=".85" fill="none"><path d="M892 638 C900 644 905 652 907 660 M884 652 C893 658 899 665 902 671"/></g>
    <path d="M844 588 L815 597 L844 602Z" fill="#d95f26"/>
    <circle cx="826" cy="578" r="3.2" fill="#222"/><circle cx="850" cy="578" r="3.2" fill="#222"/>
    <path d="M814 596 C826 610 852 610 864 594" fill="none" stroke="#444" stroke-width="1.8" stroke-linecap="round"/>
    <circle cx="812" cy="594" r="7" fill="#f6a09a" opacity=".6"/><circle cx="866" cy="592" r="7" fill="#f6a09a" opacity=".6"/>
  </g>
</g>""")

# gifts at the snowmen's feet
dots = "".join(f'<circle cx="{x}" cy="{y}" r="2.4" fill="#fff" opacity=".8"/>' for x, y in
               [(642,722),(652,736),(640,740),(656,724)])
stripes = "".join(f'<path d="M{x} {738} l10 -18" stroke="#e85d1f" stroke-width="3.4"/>' for x in (700,710,720))
S.append('<g id="gifts">'
         + gift(626, 706, 46, 36, "#e23b4e", "#ffd23e", "#c21830", dots)
         + gift(668, 720, 40, 32, "#f28bb4", "#ffe3ef", "#e7549b")
         + gift(704, 714, 42, 38, "#f5a623", "#d94fa6", "#d94fa6")
         + gift(742, 722, 50, 32, "#2b7de0", "#ffd23e", "#c21830")
         + gift(788, 710, 54, 40, "#e8622a", "#ffd23e", "#c21830")
         + gift(828, 718, 44, 34, "#d94f70", "#ffd23e", "#d94fa6")
         + "</g>")

# baubles resting in the snow (foreground left) + ground shadows
S.append("""<g id="baubles">
  <ellipse cx="265" cy="758" rx="36" ry="8" fill="#a9c2df" opacity=".7" filter="url(#soft3)"/>
  <ellipse cx="358" cy="740" rx="22" ry="6" fill="#a9c2df" opacity=".7" filter="url(#soft3)"/>
  <circle cx="265" cy="730" r="35" fill="url(#baubleBlue)"/>
  <rect x="258" y="692" width="14" height="9" rx="2" fill="#d9b23e"/>
  <use href="#flake" transform="translate(265 732) scale(.48)" color="#ffffff" opacity=".85"/>
  <ellipse cx="250" cy="714" rx="10" ry="7" fill="#fff" opacity=".75" transform="rotate(-25 250 714)" filter="url(#soft3)"/>
  <circle cx="358" cy="726" r="20" fill="url(#baubleRed)"/>
  <rect x="352" y="703" width="12" height="8" rx="2" fill="#d9b23e"/>
  <ellipse cx="349" cy="717" rx="7" ry="5" fill="#fff" opacity=".8" transform="rotate(-25 349 717)" filter="url(#soft3)"/>
</g>""")

# sparkle snow dots + colour-burn vignette on top of everything
spark = "".join(f'<circle cx="{RNG.uniform(20,910):.0f}" cy="{RNG.uniform(680,780):.0f}" r="{RNG.uniform(.8,1.8):.1f}" fill="#fff" opacity="{RNG.uniform(.4,.9):.2f}"/>' for _ in range(40))
S.append(f'<g id="snow-sparkle">{spark}</g>')
S.append(f'<rect id="vignette" width="{W}" height="{H}" fill="url(#vignette)" pointer-events="none"/>')
S.append("</svg>")

with open(OUT, "w") as f:
    f.write("\n".join(S))
print(f"wrote {OUT} ({os.path.getsize(OUT)/1024:.0f} KB)")

