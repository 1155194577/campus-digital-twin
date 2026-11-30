"""Regression tests for scripts/scrape_cuhk_indoor.py."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import scrape_cuhk_indoor as scraper


def _zz(v):
    return (v << 1) ^ (v >> 31)


def _cmd(op, count):
    return (op & 7) | (count << 3)


def _rect_commands(x0, y0, x1, y1):
    """Encode a rectangle ring in MVT commands."""
    return [
        _cmd(1, 1), _zz(x0), _zz(y0),
        _cmd(2, 3), _zz(x1 - x0), _zz(0), _zz(0), _zz(y1 - y0), _zz(x0 - x1), _zz(0),
        _cmd(7, 1),
    ]


def _lonlat_ring_area(ring):
    area = 0.0
    for i in range(len(ring) - 1):
        area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
    return abs(area) / 2.0


class TestTileGeometry(unittest.TestCase):
    def test_open_linestring_and_multilinestring(self):
        ls = scraper.tile_feature_geometry(
            [_cmd(1, 1), _zz(10), _zz(20), _cmd(2, 1), _zz(30), _zz(40)],
            2, 4096, 0, 0, 18,
        )
        self.assertEqual(ls["type"], "LineString")
        self.assertEqual(len(ls["coordinates"]), 2)
        self.assertNotEqual(ls["coordinates"][0], ls["coordinates"][-1])

        mls = scraper.tile_feature_geometry(
            [
                _cmd(1, 1), _zz(10), _zz(20), _cmd(2, 1), _zz(30), _zz(0),
                _cmd(1, 1), _zz(100), _zz(100), _cmd(2, 1), _zz(0), _zz(50),
            ],
            2, 4096, 0, 0, 18,
        )
        self.assertEqual(mls["type"], "MultiLineString")
        self.assertEqual(len(mls["coordinates"]), 2)

    def test_multipolygon_vs_polygon_with_hole(self):
        # Two exterior rings -> MultiPolygon
        mp = scraper.tile_feature_geometry(
            [
                _cmd(1, 1), _zz(0), _zz(0),
                _cmd(2, 3), _zz(100), _zz(0), _zz(0), _zz(100), _zz(-100), _zz(0),
                _cmd(7, 1),
                _cmd(1, 1), _zz(200), _zz(-100),
                _cmd(2, 3), _zz(100), _zz(0), _zz(0), _zz(100), _zz(-100), _zz(0),
                _cmd(7, 1),
            ],
            3, 4096, 0, 0, 18,
        )
        self.assertEqual(mp["type"], "MultiPolygon")
        self.assertEqual(len(mp["coordinates"]), 2)

        # Exterior + opposite-winding hole -> Polygon
        poly = scraper.tile_feature_geometry(
            [
                _cmd(1, 1), _zz(0), _zz(0),
                _cmd(2, 3), _zz(100), _zz(0), _zz(0), _zz(100), _zz(-100), _zz(0),
                _cmd(7, 1),
                _cmd(1, 1), _zz(20), _zz(-80),
                _cmd(2, 3), _zz(0), _zz(20), _zz(20), _zz(0), _zz(0), _zz(-20),
                _cmd(7, 1),
            ],
            3, 4096, 0, 0, 18,
        )
        self.assertEqual(poly["type"], "Polygon")
        self.assertEqual(len(poly["coordinates"]), 2)

    def test_tile_seam_clipping_eliminates_buffer_overlap(self):
        extent = 1024
        tx, ty, z = 214235, 114311, 18

        # Case 1: Floor lies wholly inside east tile [11..240], echoed in west tile buffer [1035..1044]
        west_buf = scraper.tile_feature_geometry(_rect_commands(1035, 691, 1044, 920), 3, extent, tx, ty, z)
        east_real = scraper.tile_feature_geometry(_rect_commands(11, 691, 240, 920), 3, extent, tx + 1, ty, z)
        self.assertIsNone(west_buf)
        self.assertIsNotNone(east_real)

        # Case 2: Floor straddles the seam: west tile has [900..1040], east tile has [-124..100]
        # Both overlap on [900..1024] vs [0..100] -> nominal clipped pieces meet at the seam with no overlap.
        west_part = scraper.tile_feature_geometry(_rect_commands(900, 100, 1040, 300), 3, extent, tx, ty, z)
        east_part = scraper.tile_feature_geometry(_rect_commands(-124, 100, 100, 300), 3, extent, tx + 1, ty, z)
        self.assertIsNotNone(west_part)
        self.assertIsNotNone(east_part)

        west_lons = [p[0] for p in west_part["coordinates"][0]]
        east_lons = [p[0] for p in east_part["coordinates"][0]]
        self.assertAlmostEqual(max(west_lons), min(east_lons), places=7)

        # Combined area equals the unclipped span [900..1124] in west tile coordinates
        whole = scraper.tile_feature_geometry(_rect_commands(900, 100, 1124, 300), 3, extent, tx, ty, z, clip=False)
        combined_area = _lonlat_ring_area(west_part["coordinates"][0]) + _lonlat_ring_area(east_part["coordinates"][0])
        self.assertAlmostEqual(combined_area, _lonlat_ring_area(whole["coordinates"][0]), places=12)

        # Point right on the seam belongs to the east tile [0, extent) and not the west tile
        west_pt = scraper.tile_feature_geometry([_cmd(1, 1), _zz(extent), _zz(100)], 1, extent, tx, ty, z)
        east_pt = scraper.tile_feature_geometry([_cmd(1, 1), _zz(0), _zz(100)], 1, extent, tx + 1, ty, z)
        self.assertIsNone(west_pt)
        self.assertIsNotNone(east_pt)

    def test_concave_polygon_split_by_tile_edge_becomes_multipolygon(self):
        # U-shaped polygon whose base extends below y=0 and two prongs extend into y=[0, 100]
        extent = 1024
        pts = [
            (100, -50), (400, -50), (400, 100), (300, 100),
            (300, -10), (200, -10), (200, 100), (100, 100),
        ]
        cmds = [_cmd(1, 1), _zz(pts[0][0]), _zz(pts[0][1]), _cmd(2, len(pts) - 1)]
        for i in range(1, len(pts)):
            cmds += [_zz(pts[i][0] - pts[i - 1][0]), _zz(pts[i][1] - pts[i - 1][1])]
        cmds.append(_cmd(7, 1))

        geom = scraper.tile_feature_geometry(cmds, 3, extent, 214235, 114311, 18)
        self.assertEqual(geom["type"], "MultiPolygon")
        self.assertEqual(len(geom["coordinates"]), 2)
        for poly in geom["coordinates"]:
            self.assertEqual(len(poly), 1)
            self.assertEqual(len(poly[0]), 5)  # clean 4-vertex rectangle + closing point

    def test_hole_crossing_tile_edge_opens_into_exterior_notch(self):
        # Exterior [0, 200] x [0, 200] (CCW in tile coords), hole [-20, 80] x [50, 150] (CW)
        extent = 1024
        ext = [(0, 0), (200, 0), (200, 200), (0, 200)]
        hole = [(-20, 50), (-20, 150), (80, 150), (80, 50)]
        clipped = scraper._clip_polygon_to_box([ext + [ext[0]], hole + [hole[0]]], extent)
        self.assertEqual(len(clipped), 1)
        # Hole opened into exterior -> single ring with 0 holes and C-shaped 8 vertices
        self.assertEqual(len(clipped[0]), 1)
        ring = clipped[0][0]
        self.assertEqual(len(ring), 9)  # 8 unique vertices + closing vertex
        # Area should be 200*200 - 80*100 = 32000
        self.assertAlmostEqual(abs(scraper._tile_ring_area(ring)) / 2.0, 32000.0, places=4)


class TestDiscoveryFailure(unittest.TestCase):
    def test_failed_discovery_preserves_existing_snapshot(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            out = Path(tmpdir) / "cuhk-indoor.json"
            original = json.dumps({"venues": [{"id": "existing"}], "features": []})
            out.write_text(original)

            class FailingApi:
                def get(self, path):
                    raise scraper.HttpError(f"503 {path}")

            with (
                mock.patch.object(scraper, "scrape_viewer_pages", return_value=({}, {"appId": "a", "secret": "s"})),
                mock.patch.object(scraper, "authenticate", return_value="tok"),
                mock.patch.object(scraper, "Mapxus", return_value=FailingApi()),
            ):
                with self.assertRaises(scraper.HttpError):
                    scraper.main(["scrape_cuhk_indoor.py", str(out)])

            self.assertEqual(out.read_text(), original)


if __name__ == "__main__":
    unittest.main()
