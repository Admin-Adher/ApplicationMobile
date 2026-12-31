"""Create an optional, bounded vector layer for a verified private PDF page.

Run offline after matching the revision, print scale and page to the existing
prepared raster. Outputs are confidential, exactly like the source drawing.
"""
import json
import sys
from pathlib import Path
import fitz
import detect_laundry
import detect_nearby
import detect_dining
import detect_suite
import detect_wetroom
from detect_support import support
from detect_dividers import find_dividers


def prepare(page):
    width, height = page.rect.width, page.rect.height
    if (page.rotation or min(width, height) <= 0 or max(width, height) > 20000 or
            page.parent.get_ocgs() and any(not layer.get('on') for layer in page.parent.get_ocgs().values())):
        raise ValueError('unsupported page')
    symbols = []
    used = set()
    for detector in (detect_laundry, detect_nearby, detect_dining, detect_suite, detect_wetroom):
        for obj in detector.detect(page):
            pts = obj['ring']
            if any(not (0 <= x <= width and 0 <= y <= height) for x, y in pts):
                continue
            identity = (obj['kind'], tuple((round(x, 2), round(y, 2)) for x, y in pts))
            if identity in used:
                continue
            used.add(identity)
            coords = [[round(x * 100 / width, 6), round(y * 100 / height, 6)] for x, y in pts]
            symbols.append([obj['kind'], coords])
            if len(symbols) > 320:
                raise ValueError('symbol limit')
    packet = {'version': 1, 'width': width, 'height': height, 'items': symbols}
    if any(kind == 'rack' for kind, _ in symbols):
        packet['support'] = support(page)
    dividers = find_dividers(page)
    if dividers:
        packet['dividers'] = dividers
    return packet


if __name__ == '__main__':
    source = Path(sys.argv[1])
    if not source.is_file() or source.stat().st_size > 48 * 1024 ** 2:
        raise ValueError('source')
    with fitz.open(source) as document:
        if not document.is_pdf or document.needs_pass or len(document) != 1:
            raise ValueError('only a single verified page is supported')
        payload = prepare(document[0])
    with open(sys.argv[2], 'x', encoding='utf8') as out:
        json.dump(payload, out, separators=(',', ':'), allow_nan=False)
