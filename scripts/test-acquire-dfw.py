"""Offline tests for range acquisition budgets/spatial filtering; no external requests."""
import importlib.util
import io
import unittest
from unittest.mock import patch
from pathlib import Path

spec = importlib.util.spec_from_file_location("acquire_dfw", Path(__file__).with_name("acquire-dfw.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Response(io.BytesIO):
    status = 206

    def __init__(self, data, url, content_range):
        super().__init__(data)
        self.url = url
        self.headers = {"Content-Range": content_range}


class AcquisitionTests(unittest.TestCase):
    def setUp(self):
        self.url = "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/2026-10-21.0/theme=places/type=place/test.parquet"

    def test_radius(self):
        self.assertEqual(module.distance_km(module.CENTER), 0)
        self.assertLess(module.distance_km((-96.797, 32.777)), module.RADIUS_KM)
        self.assertGreater(module.distance_km((-95, 34)), module.RADIUS_KM)

    def test_fixed_origin_and_range_budget(self):
        with self.assertRaises(ValueError):
            module.RangeFile("https://evil.example.com/file", 100)
        remote = module.RangeFile(self.url, 100)
        with self.assertRaises(ValueError):
            remote.seek(-1)
        remote.transferred = module.MAX_TRANSFER
        with self.assertRaises(ValueError):
            remote.read(1)

    def test_exact_range_and_position(self):
        remote = module.RangeFile(self.url, 100)
        remote.seek(10)
        with patch.object(module, "open_range", return_value=Response(b"abc", self.url, "bytes 10-12/100")) as dispatch:
            self.assertEqual(remote.read(3), b"abc")
            self.assertEqual(remote.tell(), 13)
            self.assertEqual(remote.transferred, 3)
            self.assertEqual(dispatch.call_args.args[0].get_header("Range"), "bytes=10-12")

    def test_redirect_full_body_and_bad_length_rejected(self):
        for status, url, content_range, data in [(200, self.url, "bytes 0-2/100", b"abc"), (206, "https://evil.example.com", "bytes 0-2/100", b"abc"), (206, self.url, "bytes 0-5/100", b"abc"), (206, self.url, "bytes 0-2/100", b"ab")]:
            response = Response(data, url, content_range)
            response.status = status
            with patch.object(module, "open_range", return_value=response):
                with self.assertRaises(ValueError):
                    module.RangeFile(self.url, 100).read(3)

    def test_redirect_rejected_before_destination_dispatch(self):
        with self.assertRaisesRegex(ValueError, "before destination dispatch"):
            module.NoRedirect().redirect_request(None, None, 302, "Redirect", {}, "https://127.0.0.1/private")


if __name__ == "__main__":
    unittest.main()