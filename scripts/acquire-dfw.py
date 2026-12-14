r"""Explicit, region-scoped Overture Places acquisition. Not a product runtime dependency.

Run with C:\Work\Job_Monitor\.local\data-tools\Scripts\python.exe after installing
the reviewed tools in that isolated venv. No employer website is requested.
"""
import hashlib
import io
import json
import math
import pathlib
import time
import urllib.request

import pyarrow.parquet as pq
from shapely import from_wkb

ROOT = pathlib.Path(__file__).resolve().parents[1] / ".local" / "dfw"
CENTER = (-97.107194277718, 32.735640816087)
RADIUS_KM = 80.4672
RELEASE = "2026-10-21.0"
MAX_TRANSFER = 512 * 1024 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, file, code, message, headers, new_url):
        raise ValueError("Regional data redirects are disabled before destination dispatch")


def open_range(request):
    return urllib.request.build_opener(NoRedirect()).open(request, timeout=45)


def distance_km(point):
    a, b = map(math.radians, CENTER)
    c, d = map(math.radians, point)
    v = math.sin((d - b) / 2) ** 2 + math.cos(b) * math.cos(d) * math.sin((c - a) / 2) ** 2
    return 12742 * math.asin(math.sqrt(min(1, v)))


class RangeFile(io.RawIOBase):
    """Fixed official object, exact range responses, capped transfer, no full-file fallback."""
    def __init__(self, url, size):
        if not url.startswith("https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/" + RELEASE + "/theme=places/type=place/"):
            raise ValueError("Unexpected asset origin/path")
        self.url, self.size, self.position, self.transferred = url, size, 0, 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.position

    def seek(self, offset, whence=0):
        position = offset if whence == 0 else self.position + offset if whence == 1 else self.size + offset
        if position < 0 or position > self.size:
            raise ValueError("Out-of-bounds asset seek")
        self.position = position
        return position

    def read(self, size=-1):
        size = self.size - self.position if size < 0 else min(size, self.size - self.position)
        if not size:
            return b""
        if size > 64 * 1024 * 1024 or self.transferred + size > MAX_TRANSFER:
            raise ValueError("Regional transfer budget exceeded; no world/full-object fallback")
        start, end = self.position, self.position + size - 1
        request = urllib.request.Request(self.url, headers={"Range": f"bytes={start}-{end}", "User-Agent": "JobMonitor/0.1 bounded-regional-places-test"})
        with open_range(request) as response:
            if response.status != 206 or response.headers.get("Content-Range") != f"bytes {start}-{end}/{self.size}" or response.url != self.url:
                raise ValueError("Server did not honor exact fixed-origin byte range")
            data = response.read(size + 1)
        if len(data) != size:
            raise ValueError("Truncated/oversized range")
        self.transferred += size
        self.position += size
        return data


def main():
    ROOT.mkdir(exist_ok=True, parents=True)
    plan = json.loads((ROOT / "asset-plan.json").read_text())
    if plan["release"] != RELEASE or len(plan["assets"]) > 10:
        raise ValueError("Unreviewed release or excessive assets")
    west, south, east, north = plan["bbox"]
    stats = {"release": RELEASE, "center": CENTER, "radiusKm": RADIUS_KM, "bbox": plan["bbox"], "rowsScanned": 0, "insideRadius": 0, "rowGroupsRead": 0, "rangeBytes": 0, "assets": [], "completeSelectedRows": False}
    start = time.time()
    partial = ROOT / "places.partial.jsonl"
    digest = hashlib.sha256()
    with partial.open("wb") as out:
        for asset in plan["assets"]:
            aws = asset["assets"]["aws"]
            remote = RangeFile(aws["href"], aws["file:size"])
            parquet = pq.ParquetFile(remote, pre_buffer=False)
            names = {parquet.metadata.schema.column(i).path: i for i in range(parquet.metadata.num_columns)}
            required = ["bbox.xmin", "bbox.xmax", "bbox.ymin", "bbox.ymax"]
            if any(name not in names for name in required):
                raise ValueError("Missing spatial row-group metadata; refuse unbounded scan")
            groups = []
            for i in range(parquet.num_row_groups):
                group = parquet.metadata.row_group(i)
                bounds = [group.column(names[name]).statistics for name in required]
                if any(s is None or not s.has_min_max for s in bounds):
                    raise ValueError("Missing row-group bbox statistics")
                if bounds[0].min <= east and bounds[1].max >= west and bounds[2].min <= north and bounds[3].max >= south:
                    groups.append(i)
            wanted = [name for name in ["id", "geometry", "names", "websites", "sources", "operating_status", "confidence", "categories", "basic_category", "taxonomy", "addresses"] if name in parquet.schema_arrow.names]
            compressed = sum(parquet.metadata.row_group(i).column(j).total_compressed_size for i in groups for j in range(parquet.metadata.num_columns))
            if compressed + remote.transferred > MAX_TRANSFER:
                raise ValueError("Estimated row-group bytes exceed reviewed 512 MiB cap")
            print(f"Regional asset {asset['id']}: {len(groups)}/{parquet.num_row_groups} groups; compressed upper estimate {compressed} bytes", flush=True)
            stats["assets"].append({"url": aws["href"], "fileBytes": aws["file:size"], "groups": groups, "estimatedCompressedBytes": compressed})
            for group in groups:
                for batch in parquet.iter_batches(batch_size=1000, row_groups=[group], columns=wanted, use_threads=False):
                    for row in batch.to_pylist():
                        stats["rowsScanned"] += 1
                        geometry = from_wkb(row.pop("geometry"))
                        if geometry.geom_type != "Point":
                            raise ValueError("Places dataset no longer uses Point geometry")
                        point = [geometry.x, geometry.y]
                        if distance_km(point) > RADIUS_KM + 1e-8:
                            continue
                        row["point"] = point
                        # Avoid retaining directory contact details not needed for employer identification.
                        # Preserve all licensing/source references, omit query-unneeded address data.
                        row.pop("addresses", None)
                        for source in row.get("sources") or []:
                            if source.get("update_time") is not None:
                                source["update_time"] = str(source["update_time"])
                        data = (json.dumps(row, ensure_ascii=False, default=str, separators=(",", ":")) + "\n").encode()
                        out.write(data)
                        digest.update(data)
                        stats["insideRadius"] += 1
                stats["rowGroupsRead"] += 1
                if out.tell() > 768 * 1024 * 1024 or time.time() - start > 1200:
                    raise ValueError("Regional output/time budget exceeded; partial file not promoted")
                stats["rangeBytes"] = sum(a.get("actualRangeBytes", 0) for a in stats["assets"][:-1]) + remote.transferred
                (ROOT / "acquisition-progress.json").write_text(json.dumps(stats, indent=2))
            stats["assets"][-1]["actualRangeBytes"] = remote.transferred
    partial.replace(ROOT / "places.jsonl")
    stats.update({"sha256": digest.hexdigest(), "outputBytes": (ROOT / "places.jsonl").stat().st_size, "elapsedSeconds": round(time.time() - start, 2), "accessedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "completeSelectedRows": True, "coverage": "All selected spatial row groups scanned and exact-radius records retained; NOT all businesses, confirmed employers, current vacancies or country-wide remote hiring", "attribution": "Overture Maps Foundation and per-record sources; Places source licenses CDLA-Permissive-2.0 / Apache-2.0 / CC0 as documented. Retain sources and attribution notices."})
    (ROOT / "acquisition.json").write_text(json.dumps(stats, indent=2))
    print(json.dumps(stats, indent=2), flush=True)


if __name__ == "__main__":
    main()