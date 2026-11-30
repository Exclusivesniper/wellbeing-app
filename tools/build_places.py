#!/usr/bin/env python3
"""Turn filtered OpenStreetMap GeoJSON-seq files into small per-category 1x1 degree tiles for AuraTuned's Nearby screen.
Usage: build_places.py OUT_DIR file1.geojsonseq [file2 ...]"""
import json, math, os, sys
from collections import defaultdict

KEEP = ["name", "leisure", "natural", "amenity", "shop", "sport", "tourism", "highway", "opening_hours", "website", "contact:website", "fee", "drinking_water"]

def cats(t):
    out = []
    l, n, a, sh = t.get("leisure"), t.get("natural"), t.get("amenity"), t.get("shop")
    if l in ("park", "nature_reserve") or n == "beach" or (l == "garden" and t.get("name")): out.append("ground")
    if n == "spring": out.append("spring")
    if n == "hot_spring" or a == "public_bath" or l == "sauna": out.append("soak")
    if a == "marketplace" or sh == "farm": out.append("market")
    if sh in ("health_food", "organic", "nutrition_supplements"): out.append("food")
    if t.get("sport") == "yoga" or t.get("tourism") == "viewpoint" or t.get("highway") == "trailhead": out.append("move")
    return out

def center(g):
    ty, c = g.get("type"), g.get("coordinates")
    if ty == "Point": return c[1], c[0]
    pts = []
    if ty == "Polygon": pts = c[0]
    elif ty == "MultiPolygon": pts = [p for poly in c for p in poly[0]]
    elif ty == "LineString": pts = c
    if not pts: return None
    return sum(p[1] for p in pts) / len(pts), sum(p[0] for p in pts) / len(pts)

def main():
    out_dir, files = sys.argv[1], sys.argv[2:]
    tiles = defaultdict(list); seen = set(); n = 0
    for f in files:
        with open(f, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip().lstrip("\x1e")
                if not line: continue
                try: feat = json.loads(line)
                except Exception: continue
                t = feat.get("properties") or {}
                if t.get("access") in ("private", "no", "customers"): continue
                cs = cats(t)
                if not cs: continue
                c = center(feat.get("geometry") or {})
                if not c: continue
                la, lo = round(c[0], 5), round(c[1], 5)
                tags = {k: str(t[k])[:160] for k in KEEP if k in t}
                for cat in cs:
                    key = (cat, tags.get("name", ""), round(la, 3), round(lo, 3))
                    if key in seen: continue
                    seen.add(key)
                    tiles[(cat, math.floor(la), math.floor(lo))].append([la, lo, tags]); n += 1
    index = defaultdict(list)
    for (cat, a, b), items in tiles.items():
        d = os.path.join(out_dir, cat); os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, f"{a}_{b}.json"), "w", encoding="utf-8") as fh: json.dump(items, fh, separators=(",", ":"), ensure_ascii=False)
        index[cat].append(f"{a}_{b}")
    with open(os.path.join(out_dir, "index.json"), "w") as fh: json.dump({k: sorted(v) for k, v in index.items()}, fh, separators=(",", ":"))
    print(f"{n} places in {len(tiles)} tiles:", {k: len(v) for k, v in index.items()})

if __name__ == "__main__": main()
