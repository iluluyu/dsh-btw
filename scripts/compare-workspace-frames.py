# Compare Chromium compositor frames from --native-draft (requires Pillow).
import json, sys
from PIL import Image, ImageChops, ImageFilter

d = json.load(open(sys.argv[1]))
a = Image.open(d['before']).convert('RGB')
b = Image.open(d['after']).convert('RGB')
menu = Image.open(d['menu']).convert('RGB')
probe = tuple(d['menuProbe'])
probe_mask = [max(p) > 24 for p in ImageChops.difference(a.crop(probe), menu.crop(probe)).getdata()]
assert sum(probe_mask) > 100, 'menu probe must distinguish open from closed'
# Check the final frame independently: otherwise accepting either reference
# would silently bless a missing mode label or a changed dashed outline.
after_diff = {}
for name, rect in d['rect'].items():
        after_box = tuple(d['afterRect'][name])
        before_crop, after_crop = a.crop(tuple(rect)), b.crop(after_box)
        assert before_crop.size == after_crop.size, f'{name} changed dimensions'
        if name == 'mode':
                before_crop = before_crop.filter(ImageFilter.GaussianBlur(1))
                after_crop = after_crop.filter(ImageFilter.GaussianBlur(1))
        # Fractional layout coordinates can shift text rasterization by one
        # pixel as the adjacent workspace name changes width.
        shifts = range(-2, 3) if name == 'mode' else (0,)
        inset = 2 if name == 'mode' else 0  # Include the card's outer dashed border.
        width, height = before_crop.size
        inner = before_crop.crop((inset, inset, width - inset, height - inset))
        count = min(sum(max(p) > (40 if name == 'mode' else 24) for p in ImageChops.difference(inner, after_crop.crop((inset + dx, inset + dy, width - inset + dx, height - inset + dy))).getdata()) for dx in shifts for dy in shifts)
        if count > (100 if name == 'card' else 30):
                after_diff[name] = count
# Report final-frame failures alongside transition failures so the browser run
# can still exercise the remaining round trips and physical cleanup.
# The menu can cover only part of the composer. Mask the actual changed menu
# pixels (including a small shadow/antialias margin), and inspect the rest.
menu_mask = ImageChops.difference(a, menu).convert('L').point(lambda x: 255 if x > 12 else 0).filter(ImageFilter.MaxFilter(7))
result = ([{'path': d['after'], 'state': 'after', 'differentPixels': after_diff}] if after_diff else [])
samples = []
menu_frames = 0
for f in d['frames']:
        im = Image.open(f['path']).convert('RGB')
        diff = ImageChops.difference(im.crop(probe), menu.crop(probe))
        covered = sum(m and max(p) <= 24 for m, p in zip(probe_mask, diff.getdata())) > sum(probe_mask) * .8
        menu_frames += covered
        reasons = {}
        for name, rect in d['rect'].items():
                counts = []
                for box, ref in ((tuple(rect), a), (tuple(d['afterRect'][name]), b)):
                        pixels = ImageChops.difference(im.crop(box), ref.crop(box)).getdata()
                        visible = menu_mask.crop(box).getdata() if covered else [0] * ((box[2] - box[0]) * (box[3] - box[1]))
                        counts.append(sum(not masked and max(p) > 24 for p, masked in zip(pixels, visible)))
                if min(counts) > (100 if name == 'card' else 30):
                        reasons[name] = counts
        samples.append({**f, 'state': 'anomaly' if reasons else ('menu-visible-region' if covered else 'reference')})
        if reasons:
                result.append({'path': f['path'], 'timestamp': f['timestamp'], 'differentPixels': reasons})
print(json.dumps({'label': d['label'], 'rect': d['rect'], 'frames': len(d['frames']), 'menuFrames': menu_frames, 'afterDifferentPixels': after_diff, 'samples': samples, 'anomalies': result}))
