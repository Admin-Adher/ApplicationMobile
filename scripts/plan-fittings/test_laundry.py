"""Synthetic vector tests. Run with python -m unittest discover -s scripts/plan-fittings."""
import math
import unittest

from detect_laundry import Stroke, _finishers, _read


def turn(x, y, q):
    for _ in range(q):
        x, y = -y, x
    return [100+x, 100+y]


def rotated(paths, q):
    return [Stroke(k, *turn(x, y, q), *((h, w) if q % 2 else (w, h)))
            for k, x, y, w, h in reversed(paths)]


def symbol(width, height, features):
    # One diagonal sets the frame. The other strokes are abstract bounds
    # for functional parts, expressed in hundredths of the drawing frame.
    return [Stroke('l', width/2, height/2, width, height)] + [
        Stroke('l'*segments, x*width/100, y*height/100, w*width/100, h*height/100)
        for segments, x, y, w, h in features
    ]


def front_unit():
    paths = [
        Stroke('R', 10, 33, 20, 30),
        Stroke('l', 10, 36, 20, 0), Stroke('l', 10, 45, 20, 0),
        Stroke('l'*12, 3, 40, 4, 4),
        Stroke('l', .1, 9, 0, 18), Stroke('l', .5, 9, 0, 18),
        Stroke('lll', 10, 17, 5, 2),
    ]
    arc = [(.5+16*math.sin(i*math.pi/12), 18-16*math.cos(i*math.pi/12))
           for i in range(7)]
    for (x, y), (u, v) in zip(arc, arc[1:]):
        paths.append(Stroke('l', (x+u)/2, (y+v)/2, u-x, v-y))
    return paths


class LaundryTest(unittest.TestCase):
    def check_station(self, kind, paths, width, height, left=0, right=None):
        right = width if right is None else right
        corners = [(left, 0), (right, 0), (right, height), (left, height)]
        for q in range(4):
            with self.subTest(kind=kind, rotation=q):
                result = list(_finishers(rotated(paths, q)))
                self.assertEqual(result, [dict(kind=kind, ring=[turn(*p, q) for p in corners])])
                # Missing a functional part must veto the identification.
                for i in range(1, len(paths)):
                    self.assertEqual(list(_finishers(rotated(paths[:i]+paths[i+1:], q))), [])

    def test_shirt_press_keeps_bed_limits(self):
        paths = symbol(60, 30, [(3, 25, 50, 40, 40), (3, 70, 50, 40, 40),
                                (8, 40, 45, 15, 20), (6, 80, 95, 20, 10)])
        self.check_station('shirtPress', paths, 60, 30, 3, 54)

    def test_collar_press(self):
        paths = symbol(24, 36, [(9, 50, 30, 30, 40), (4, 50, 95, 95, 10),
                                (7, 10, 60, 10, 25), (7, 90, 60, 10, 25)])
        self.check_station('collarPress', paths, 24, 36)

    def test_trouser_finisher(self):
        paths = symbol(24, 36, [(4, 35, 40, 3, 60), (4, 65, 40, 3, 60),
                                (12, 20, 50, 25, 10), (12, 80, 50, 25, 10)])
        self.check_station('trouserFinisher', paths, 24, 36)

    def test_form_finisher(self):
        paths = symbol(30, 30, [(8, 45, 35, 20, 5), (8, 45, 65, 20, 5),
                                (24, 40, 50, 20, 20), (6, 80, 50, 40, 60),
                                (6, 45, 90, 50, 20)])
        self.check_station('formFinisher', paths, 30, 30)

    def test_closed_bodies_and_door_side(self):
        first = front_unit()
        second = [p._replace(x=p.x+21) for p in first]
        for q in range(4):
            with self.subTest(rotation=q):
                pair = _read(rotated(first+second, q))
                expected = [dict(kind='frontUnit', ring=[turn(x+offset, y, q) for x, y in
                            [(20, 48), (0, 48), (0, 18), (20, 18)]]) for offset in (0, 21)]
                self.assertCountEqual(pair, expected)
                self.assertEqual(_read(rotated(first, q)), [])
                self.assertEqual(_read(rotated(first+second[:-1], q)), [])
                self.assertEqual(_read(rotated(first+second[:3]+second[4:], q)), [])


if __name__ == '__main__':
    unittest.main()
