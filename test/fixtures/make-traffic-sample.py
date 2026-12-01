"""Builds traffic-sample.pmtiles, a tiny stand-in for the Road Traffic Census
tiles the traffic layer reads (see extension/viewer/traffic.js).

It has a handful of made-up roads around the test route in loop.gpx, with the
same layer name and property names as the real tiles, at zoom 4 to 14.

    pip install pmtiles mapbox-vector-tile shapely
    python test/fixtures/make-traffic-sample.py
"""

import gzip
import math
from pathlib import Path

import mapbox_vector_tile
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer
from shapely.geometry import LineString, box

LAYER = "traffic_census_2021"
VEHICLES = "２４時間自動車類交通量（上下合計）／合計（台）"
LARGE = "２４時間自動車類交通量（上下合計）／大型車（台）"
LARGE_SHARE = "昼間１２時間大型車混入率（％）"
ROAD_TYPE = "道路種別"
ROAD_NAME = "路線名"
LANES = "車線数"

# (lon, lat) pairs. The test route runs from 139.0855 to 139.2255 east and
# 35.9417 to 36.0417 north.
ROADS = [
    # Heavy: a national road straight across the middle.
    ([(139.04, 35.9917), (139.27, 35.9917)],
     {ROAD_TYPE: "3：一般国道", ROAD_NAME: "一般国道２９９号", LANES: 2,
      VEHICLES: 14200, LARGE: 2130, LARGE_SHARE: 15.0}),
    # Busy: a main prefectural road, north to south.
    ([(139.1555, 35.92), (139.1555, 36.06)],
     {ROAD_TYPE: "4：主要地方道（都道府県道）", ROAD_NAME: "秩父上名栗線", LANES: 2,
      VEHICLES: 6400, LARGE: 512, LARGE_SHARE: 8.0}),
    # Moderate.
    ([(139.06, 35.93), (139.25, 36.05)],
     {ROAD_TYPE: "6：一般都道府県道", ROAD_NAME: "皆野両神荒川線", LANES: 2,
      VEHICLES: 2300, LARGE: 115, LARGE_SHARE: 5.0}),
    # Quiet, with its count as text to check that text is read as a number.
    ([(139.06, 36.05), (139.25, 35.93)],
     {ROAD_TYPE: "6：一般都道府県道", ROAD_NAME: "三峰口停車場線", LANES: 1,
      VEHICLES: "640", LARGE: "19", LARGE_SHARE: 3.0}),
    # An expressway.
    ([(139.04, 36.03), (139.27, 36.03)],
     {ROAD_TYPE: "1：高速自動車国道", ROAD_NAME: "関越自動車道", LANES: 4,
      VEHICLES: 41000, LARGE: 12300, LARGE_SHARE: 30.0}),
    # In the census but without a count.
    ([(139.04, 35.955), (139.27, 35.955)],
     {ROAD_TYPE: "6：一般都道府県道", ROAD_NAME: "下吉田秩父線", LANES: 2}),
]

EXTENT = 4096
BUFFER = 64
MIN_ZOOM, MAX_ZOOM = 4, 14


def to_world(lon, lat):
    """Longitude and latitude to web mercator, as fractions of the world."""
    x = (lon + 180) / 360
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2
    return x, y


def tile(z, x, y):
    clip = box(-BUFFER, -BUFFER, EXTENT + BUFFER, EXTENT + BUFFER)
    features = []
    for coords, properties in ROADS:
        line = LineString(
            [((wx * 2**z - x) * EXTENT, (wy * 2**z - y) * EXTENT) for wx, wy in (to_world(*c) for c in coords)]
        ).intersection(clip)
        if not line.is_empty:
            features.append({"geometry": line, "properties": properties})
    if not features:
        return None
    return mapbox_vector_tile.encode(
        [{"name": LAYER, "features": features}],
        default_options={"y_coord_down": True, "extents": EXTENT},
    )


def main():
    lons = [lon for coords, _ in ROADS for lon, _ in coords]
    lats = [lat for coords, _ in ROADS for _, lat in coords]
    west, east, south, north = min(lons), max(lons), min(lats), max(lats)

    tiles = {}
    for z in range(MIN_ZOOM, MAX_ZOOM + 1):
        x0, y0 = (int(v * 2**z) for v in to_world(west, north))
        x1, y1 = (int(v * 2**z) for v in to_world(east, south))
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                data = tile(z, x, y)
                if data:
                    tiles[zxy_to_tileid(z, x, y)] = gzip.compress(data, mtime=0)

    out = Path(__file__).with_name("traffic-sample.pmtiles")
    with open(out, "wb") as f:
        writer = Writer(f)
        for tile_id in sorted(tiles):
            writer.write_tile(tile_id, tiles[tile_id])
        writer.finalize(
            {
                "tile_type": TileType.MVT,
                "tile_compression": Compression.GZIP,
                "min_lon_e7": int(west * 1e7),
                "min_lat_e7": int(south * 1e7),
                "max_lon_e7": int(east * 1e7),
                "max_lat_e7": int(north * 1e7),
                "center_zoom": 11,
                "center_lon_e7": int((west + east) / 2 * 1e7),
                "center_lat_e7": int((south + north) / 2 * 1e7),
            },
            {
                "name": "Made-up traffic data for tests",
                "vector_layers": [{"id": LAYER, "fields": {}, "minzoom": MIN_ZOOM, "maxzoom": MAX_ZOOM}],
            },
        )
    print(f"wrote {out.name}: {len(tiles)} tiles, {out.stat().st_size} bytes")


if __name__ == "__main__":
    main()
