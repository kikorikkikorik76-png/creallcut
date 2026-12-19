#!/usr/bin/env python3
"""Подставляет иконку creallcut в сгенерированный Capacitor-проект Android и
разрешает HTTP-трафик (сервер в локальной сети). Запуск из android-app/ после `cap add android`."""
import os, re, sys
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, 'frontend', 'assets')
RES = os.path.join(ROOT, 'android-app', 'android', 'app', 'src', 'main', 'res')
MAIN = os.path.dirname(RES)
BG = '#120a2c'

if not os.path.isdir(RES):
    sys.exit('Нет android-app/android — сначала выполните: npx cap add android')

full = Image.open(os.path.join(ASSETS, 'icon-source-1024.png')).convert('RGBA')
fg = Image.open(os.path.join(ASSETS, 'icon-foreground-1024.png')).convert('RGBA')

LEGACY = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}
ADAPT = {'mdpi': 108, 'hdpi': 162, 'xhdpi': 216, 'xxhdpi': 324, 'xxxhdpi': 432}

def circle(im):
    s = im.size[0]
    mask = Image.new('L', (s * 4, s * 4), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, s * 4 - 1, s * 4 - 1), fill=255)
    mask = mask.resize((s, s), Image.LANCZOS)
    out = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    out.paste(im, (0, 0), mask)
    return out

for d in LEGACY:
    folder = os.path.join(RES, f'mipmap-{d}')
    os.makedirs(folder, exist_ok=True)
    sq = full.resize((LEGACY[d], LEGACY[d]), Image.LANCZOS)
    sq.save(os.path.join(folder, 'ic_launcher.png'))
    circle(sq).save(os.path.join(folder, 'ic_launcher_round.png'))
    fg.resize((ADAPT[d], ADAPT[d]), Image.LANCZOS).save(os.path.join(folder, 'ic_launcher_foreground.png'))

with open(os.path.join(RES, 'values', 'ic_launcher_background.xml'), 'w') as f:
    f.write(f'<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">{BG}</color>\n</resources>\n')

# Тёмный сплэш с логотипом вместо белого по умолчанию
for name in os.listdir(RES):
    p = os.path.join(RES, name, 'splash.png')
    if name.startswith('drawable') and os.path.exists(p):
        w, h = Image.open(p).size
        canvas = Image.new('RGBA', (w, h), BG)
        s = int(min(w, h) * 0.32)
        logo = fg.resize((s, s), Image.LANCZOS)
        canvas.paste(logo, ((w - s) // 2, (h - s) // 2), logo)
        canvas.convert('RGB').save(p)

# Манифест: HTTP к серверу в локальной сети, правильное имя
mf = os.path.join(MAIN, 'AndroidManifest.xml')
txt = open(mf, encoding='utf8').read()
if 'usesCleartextTraffic' not in txt:
    txt = txt.replace('<application', '<application\n        android:usesCleartextTraffic="true"', 1)
if 'android.permission.INTERNET' not in txt:
    txt = txt.replace('</manifest>', '    <uses-permission android:name="android.permission.INTERNET" />\n</manifest>')
open(mf, 'w', encoding='utf8').write(txt)
print('Иконка и манифест Android обновлены')
