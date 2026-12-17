#!/usr/bin/env python3
"""Erzeugt die App-Icon-Varianten aus einer gemeinsamen Vorlage.

Aufruf im Projektordner:

    python3 tools/icon-variants.py

Schreibt:
  ui/img/icons/<id>.svg                      Vorschau in den Einstellungen
  src-tauri/icons/variants/<id>.png          Fenster-/Starter-Icon am Desktop (256 px)
  src-tauri/gen/android/.../res/drawable/    Android: Hintergrund und Vordergrund als Vektoren
  src-tauri/gen/android/.../res/mipmap-anydpi-v26/ic_launcher*.xml

Zum Rendern der PNGs wird rsvg-convert, Inkscape oder ImageMagick benötigt.
Neue Varianten zusätzlich in ui/js/appearance.js (ICON_VARIANTS),
src-tauri/src/app_icon.rs (VARIANTS), MainActivity.kt (ICONS) und als
<activity-alias> im AndroidManifest.xml eintragen.
"""

import pathlib
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
RES = ROOT / "src-tauri/gen/android/app/src/main/res"

# ID, Verlauf oben links, Verlauf unten rechts, Sprechblase, Punkte
VARIANTS = [
    ("rost", "#f76707", "#a8320a", "#fff8f1", "#c2410c"),
    ("wald", "#40c057", "#1e6b33", "#f2fff5", "#2b8a3e"),
    ("ozean", "#4dabf7", "#1c4f99", "#f0f7ff", "#1971c2"),
    ("lavendel", "#9775fa", "#5235ab", "#f7f3ff", "#6741d9"),
    ("kirsche", "#f06595", "#a3174a", "#fff3f7", "#c2255c"),
    ("gold", "#ffc94d", "#e07b00", "#fffaeb", "#d9480f"),
    ("nacht", "#3b3a45", "#101014", "#f8f9fa", "#e8590c"),
    ("hell", "#ffffff", "#e6e1dc", "#e8590c", "#ffffff"),
]

BUBBLE = ("M300 300h424a90 90 0 0 1 90 90v220a90 90 0 0 1-90 90H494l-120 100V700h-74"
          "a90 90 0 0 1-90-90V390a90 90 0 0 1 90-90z")
DOTS = (392, 512, 632)
DOT_Y = 500
DOT_R = 42


def circle_path(cx, cy, r):
    return f"M{cx - r} {cy}a{r} {r} 0 1 0 {2 * r} 0a{r} {r} 0 1 0 {-2 * r} 0z"


DOTS_PATH = "".join(circle_path(x, DOT_Y, DOT_R) for x in DOTS)


def svg(c1, c2, bubble, dots):
    circles = "\n".join(
        f'  <circle cx="{x}" cy="{DOT_Y}" r="{DOT_R}" fill="{dots}"/>' for x in DOTS)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="{c1}"/>
      <stop offset="1" stop-color="{c2}"/>
    </linearGradient>
    <linearGradient id="shine" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.22"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect x="64" y="64" width="896" height="896" rx="220" fill="url(#bg)"/>
  <rect x="64" y="64" width="896" height="448" rx="220" fill="url(#shine)"/>
  <path d="{BUBBLE}" fill="{bubble}"/>
{circles}
</svg>
"""


# Android: Vordergrund 108 × 108 dp, sichtbar ist ein Kreis von 66 dp in der Mitte.
SCALE = 0.088
TX = round(54 - 512 * SCALE, 3)
TY = round(54 - 550 * SCALE, 3)
GROUP = (f'android:scaleX="{SCALE}" android:scaleY="{SCALE}" '
         f'android:translateX="{TX}" android:translateY="{TY}"')
VECTOR_HEAD = ('<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'
               '    android:width="108dp" android:height="108dp"\n'
               '    android:viewportWidth="108" android:viewportHeight="108">\n')
GENERATED = "<!-- Erzeugt von tools/icon-variants.py – nicht von Hand ändern. -->\n"


def argb(color):
    return "#FF" + color.lstrip("#").upper()


def foreground(bubble, dots):
    return (f'<?xml version="1.0" encoding="utf-8"?>\n{GENERATED}{VECTOR_HEAD}'
            f'  <group {GROUP}>\n'
            f'    <path android:fillColor="{argb(bubble)}" android:pathData="{BUBBLE}"/>\n'
            f'    <path android:fillColor="{argb(dots)}" android:pathData="{DOTS_PATH}"/>\n'
            '  </group>\n</vector>\n')


def monochrome():
    # Für „Designte Symbole“ (Android 13+): Sprechblase mit ausgestanzten Punkten.
    return (f'<?xml version="1.0" encoding="utf-8"?>\n{GENERATED}{VECTOR_HEAD}'
            f'  <group {GROUP}>\n'
            f'    <path android:fillColor="#FF000000" android:fillType="evenOdd"\n'
            f'        android:pathData="{BUBBLE}{DOTS_PATH}"/>\n'
            '  </group>\n</vector>\n')


def background(c1, c2):
    return (f'<?xml version="1.0" encoding="utf-8"?>\n{GENERATED}'
            '<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">\n'
            f'  <gradient android:angle="315" android:startColor="{argb(c1)}" android:endColor="{argb(c2)}"/>\n'
            '</shape>\n')


def adaptive(name):
    return (f'<?xml version="1.0" encoding="utf-8"?>\n{GENERATED}'
            '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
            f'  <background android:drawable="@drawable/ic_launcher_bg_{name}"/>\n'
            f'  <foreground android:drawable="@drawable/ic_launcher_fg_{name}"/>\n'
            '  <monochrome android:drawable="@drawable/ic_launcher_mono"/>\n'
            '</adaptive-icon>\n')


def render(svg_path, png_path, size=256):
    if shutil.which("rsvg-convert"):
        cmd = ["rsvg-convert", "-w", str(size), "-h", str(size), "-o", str(png_path), str(svg_path)]
    elif shutil.which("inkscape"):
        cmd = ["inkscape", str(svg_path), "--export-type=png", f"--export-filename={png_path}",
               "-w", str(size), "-h", str(size)]
    elif shutil.which("magick"):
        cmd = ["magick", "-background", "none", "-density", "96", str(svg_path),
               "-resize", f"{size}x{size}", str(png_path)]
    else:
        sys.exit("Kein SVG-Renderer gefunden (rsvg-convert, inkscape oder magick).")
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main():
    svg_dir = ROOT / "ui/img/icons"
    png_dir = ROOT / "src-tauri/icons/variants"
    svg_dir.mkdir(parents=True, exist_ok=True)
    png_dir.mkdir(parents=True, exist_ok=True)
    android = RES.is_dir()
    if android:
        (RES / "drawable").mkdir(exist_ok=True)
        (RES / "mipmap-anydpi-v26").mkdir(exist_ok=True)
        (RES / "drawable/ic_launcher_mono.xml").write_text(monochrome())

    with tempfile.TemporaryDirectory() as tmp:
        for name, c1, c2, bubble, dots in VARIANTS:
            text = svg(c1, c2, bubble, dots)
            (svg_dir / f"{name}.svg").write_text(text)
            src = pathlib.Path(tmp) / f"{name}.svg"
            src.write_text(text)
            render(src, png_dir / f"{name}.png")
            if android:
                (RES / f"drawable/ic_launcher_bg_{name}.xml").write_text(background(c1, c2))
                (RES / f"drawable/ic_launcher_fg_{name}.xml").write_text(foreground(bubble, dots))
                (RES / f"mipmap-anydpi-v26/ic_launcher_{name}.xml").write_text(adaptive(name))
            print("✓", name)

    if android:
        # Standard-Icon der App = erste Variante
        (RES / "mipmap-anydpi-v26/ic_launcher.xml").write_text(adaptive(VARIANTS[0][0]))


if __name__ == "__main__":
    main()
