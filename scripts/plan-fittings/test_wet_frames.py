"""Synthetic sanitary labels, door leaves and independent vetoes."""
import math
import unittest

from detect_wet_frames import detect, openings, niches


class Page:
    rotation = 0

    def __init__(self, paths, name='SHOWER', code='Z08'):
        self.paths = paths
        self.words = [(92, 31, 116, 39.8, name), (96, 41, 112, 49, code)]

    def get_cdrawings(self):
        return self.paths

    def get_text(self, mode):
        assert mode == 'words'
        return self.words


def stroke(rect, items, pen=1):
    return {'type': 's', 'rect': rect, 'color': (0, 0, 0), 'width': pen, 'items': items}


def quad(rect):
    x, y, r, b = rect
    return stroke(rect, [('qu', ((x, y), (r, y), (x, b), (r, b)))])


def line(x, y, r, b):
    return stroke((x, y, r, b), [('l', (x, y), (r, b))])


def tag():
    rect = (84, 40, 124, 50)
    return [quad(rect), {'type': 'f', 'fill': (1, 1, 1), 'items': [('re', rect, 1)],
                         'rect': rect}, quad(rect)]


def door():
    arc = [(50.6+30*math.cos(i*math.pi/20), 40+30*math.sin(i*math.pi/20)) for i in range(11)]
    return [quad((50, 40, 50.6, 70)),
            stroke((50.6, 40, 80.6, 70), [('l', a, b) for a, b in zip(arc, arc[1:])], .4),
            line(50.6, 40, 80.6, 40), line(48, 39.5, 56, 39.5), line(48, 70.5, 56, 70.5),
            line(48, 70.5, 48, 89.5), line(48.8, 70.5, 48.8, 89.5)]


class FrameTest(unittest.TestCase):
    def test_recess_needs_both_returns_and_diagonal_hatch(self):
        edges = [line(81, 24, 118, 24), line(82.5, 25.5, 116.5, 25.5),
                 line(82.5, 25.5, 82.5, 35), line(116.5, 25.5, 116.5, 35)]
        for x in (83, 88, 93, 98, 103):
            edge = line(x, 35.5, x+10, 25.5)
            edge.update(color=(.81, .81, .81),width=.45,rect=(x,25.5,x+10,35.5))
            edges.append(edge)
        self.assertEqual(niches(Page(tag()+edges)), [[81,24,118,40]])
        self.assertEqual(niches(Page(tag()+edges[:3]+edges[4:])), [])
        self.assertEqual(niches(Page(tag()+edges[:4])), [])
        self.assertEqual(niches(Page(tag()+edges, name='WC')), [])

    def test_requires_matching_outlines_and_mask(self):
        paths = tag()
        self.assertEqual(detect(Page(paths)), [
            {'kind': 'wetFrame', 'ring': [[84, 40], [124, 40], [124, 50], [84, 50]]}])
        for i in range(len(paths)):
            self.assertEqual(detect(Page(paths[:i]+paths[i+1:])), [])
        paths[1]['fill_opacity'] = .6
        self.assertEqual(detect(Page(paths)), [])

    def test_requires_sanitary_label_and_single_centered_code(self):
        self.assertEqual(detect(Page(tag(), name='CORRIDOR')), [])
        self.assertEqual(detect(Page(tag(), code='TEXT')), [])
        page = Page(tag())
        page.words.append(page.words[-1])
        self.assertEqual(detect(page), [])
        page = Page(tag())
        page.rotation = 90
        self.assertEqual(detect(page), [])

    def test_never_identifies_an_overprinted_wall_as_a_free_frame(self):
        for wall in [line(58, 40, 170, 40), quad((72, 50, 142, 54))]:
            self.assertEqual(detect(Page([wall]+tag())), [])

    def test_requires_shower_frame_arc_leaf_jambs_and_return(self):
        parts = door()
        self.assertEqual(openings(Page(tag()+parts)), [
            {'kind': 'wetOpening', 'ring': [[48, 39.5], [56, 39.5], [56, 70.5], [48, 70.5]],
             'returnTo': [48, 89.5]}])
        for i in range(len(parts)):
            self.assertEqual(openings(Page(tag()+parts[:i]+parts[i+1:])), [])
        self.assertEqual(openings(Page(tag()+parts, name='TOILET')), [])
        self.assertEqual(openings(Page(tag()+parts+[line(49, 38, 49, 76)])), [])


if __name__ == '__main__':
    unittest.main()
