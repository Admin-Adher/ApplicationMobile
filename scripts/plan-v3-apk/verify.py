"""Tap visible Android controls, then check rendered pixels on Android's RGBA screen."""
import re
import subprocess
import time
from xml.etree import ElementTree

def adb(*args):
    return subprocess.check_output(['adb', *map(str, args)], timeout=25)

def await_control(label):
    for _ in range(10):
        try:
            adb('shell', 'uiautomator', 'dump', '/sdcard/v3.xml')
            tree = ElementTree.fromstring(adb('exec-out', 'cat', '/sdcard/v3.xml'))
        except (ElementTree.ParseError, subprocess.CalledProcessError):
            time.sleep(1)
            continue
        nodes = {token: n for n in tree.iter('node') for token in
                 [n.get('content-desc'), n.get('text')] if token}
        if 'FAILED' in nodes:
            raise RuntimeError('APK reported failure')
        if label in nodes:
            if label == 'REVOKE' and 'ONE MOVED' not in nodes:
                raise RuntimeError('Comparison result missing')
            print('Observed', label, flush=True)
            return list(map(int, re.findall(r'\d+', nodes[label].get('bounds'))))
        time.sleep(1)
    raise RuntimeError('Missing control ' + label)

def tap(bounds):
    x, y, u, v = bounds
    adb('shell', 'input', 'tap', (x+u)//2, (y+v)//2)

def colors(first, second):
    time.sleep(.5)
    frame = adb('exec-out', 'screencap')
    # RGBA_8888, with a 12 or 16 byte metadata header.
    assert int.from_bytes(frame[8:12], 'little') in (1, 2)
    samples = memoryview(frame)[16:]
    red = blue = 0
    for i in range(0, len(samples)-4, 4*17):
        r,g,b = samples[i:i+3]
        red += r > 140 and g < 95 and b < 90
        blue += b > 140 and g < 115 and r < 90
    print('Visible red and blue samples', red, blue, flush=True)
    assert (red > 500, blue > 500) == (first, second)

adb('shell', 'am', 'start', '-W', '-n', 'com.buildtrack.planfixture/.MainActivity')
tap(await_control('OPEN'))
compare = await_control('COMPARE')
colors(True, False)
tap(compare)
revoke = await_control('REVOKE')
colors(True, True)
tap(revoke)
await_control('DENIED')
colors(False, False)
print('Two drawings displayed, one move detected, revoked read refused.')
