"""Synthetic vector checks for partition and doorway evidence."""
import unittest
from detect_support import support


class Page:
    def __init__(self, paths, rotation=0):
        self.paths = paths
        self.rotation = rotation

    def get_cdrawings(self):
        return self.paths


def line(a, b, weight, tint=0):
    return {'type': 's', 'rect': (*a, *b), 'width': weight,
            'color': (tint,)*3, 'items': [('l', a, b)]}


def mask(x, y, r, b):
    return {'type': 'f', 'rect': (x, y, r, b), 'fill': (1, 1, 1),
            'items': [('re', (x, y, r, b), 1)]}


def hatches(x, first, last):
    return [line((x, y), (x+3, y+3), .25, .5) for y in range(first, last, 2)]


class SupportTest(unittest.TestCase):
    def test_requires_both_mask_and_hatching(self):
        hatch = hatches(12, 20, 58)
        slab = [mask(12, 20, 15, 60)]
        self.assertEqual(support(Page(hatch)), {})
        self.assertEqual(support(Page(slab)), {})
        self.assertEqual(support(Page(hatch+slab, 90)), {})
        self.assertEqual(support(Page(hatch+slab))['walls'], [[1, 13.5, 20, 60, 3]])

    def test_preserves_an_opening(self):
        paths = [mask(12, 20, 15, 100), mask(12, 50, 15, 70)]
        paths += hatches(12, 20, 48)+hatches(12, 70, 98)
        packet = support(Page(paths))
        self.assertEqual(packet['walls'], [[1, 13.5, 20, 50, 3], [1, 13.5, 70, 100, 3]])

    def test_quadruply_drawn_partition_and_paired_door(self):
        faces = [line((10, y), (75, y), weight)
                 for y, weight in [(10, 1), (10.4, .6), (13.6, .6), (14, 1)]]
        swing = [line((x, 32), (x, 52), .5) for x in [18, 19, 58, 59]]
        for k in range(len(faces)):
            self.assertEqual(support(Page(faces[:k]+faces[k+1:]+swing)), {})
        self.assertEqual(support(Page(faces+swing[:-1]))['swings'], [])
        self.assertEqual(support(Page(faces+swing))['swings'], [[18, 32, 59, 52]])


if __name__ == '__main__':
    unittest.main()
