import functools
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
import tempfile
from threading import Thread
import unittest

from resto.camera import CaptureError, capture_frame, record_clip


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


class CaptureTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.video = self.root / "sample.ts"
        self.output = self.root / "snapshot.jpg"
        subprocess.run(
            [
                "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                "testsrc2=size=160x120:rate=25", "-f", "lavfi", "-i",
                "sine=frequency=440:sample_rate=48000", "-t", "1",
                "-c:v", "mpeg2video", "-c:a", "mp2",
                str(self.video),
            ],
            check=True,
            timeout=10,
        )

    def assert_valid_snapshot(self):
        result = subprocess.check_output(
            [
                "ffprobe", "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=codec_name,width,height",
                "-of", "csv=p=0", str(self.output),
            ],
            text=True,
            timeout=5,
        )
        self.assertEqual(result.strip(), "mjpeg,160,120")

    def test_file(self):
        capture_frame(str(self.video), self.output, kind="file")
        self.assert_valid_snapshot()

    def test_http(self):
        handler = functools.partial(QuietHandler, directory=str(self.root))
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                url = f"http://127.0.0.1:{server.server_port}/sample.ts"
                capture_frame(url, self.output, kind="url")
                self.assert_valid_snapshot()
                clip = self.root / "clip.mp4"
                record_clip(url, clip, kind="url", duration=0.6)
                result = subprocess.check_output(
                    ["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(clip)],
                    text=True,
                    timeout=5,
                )
                stream, = json.loads(result)["streams"]
                self.assertEqual(stream["codec_name"], "h264")
                self.assertGreater(int(stream["nb_frames"]), 1)
                self.assertAlmostEqual(float(stream["duration"]), 0.6, delta=0.05)
                capture_frame(str(clip), self.output, kind="file")
                self.assert_valid_snapshot()
            finally:
                server.shutdown()
                thread.join()

    def test_failed_clip_preserves_existing_output(self):
        invalid = self.root / "invalid.ts"
        invalid.write_bytes(b"invalid video")
        output = self.root / "clip.mp4"
        output.write_bytes(b"existing")
        with self.assertRaises(CaptureError):
            record_clip(str(invalid), output, kind="file", duration=1)
        self.assertEqual(output.read_bytes(), b"existing")
        self.assertEqual(list(self.root.glob("*.mp4")), [output])

    def test_failed_decode_preserves_existing_output(self):
        invalid = self.root / "invalid.ts"
        invalid.write_bytes(b"invalid video")
        self.output.write_bytes(b"existing")
        with self.assertRaises(CaptureError):
            capture_frame(str(invalid), self.output, kind="file")
        self.assertEqual(self.output.read_bytes(), b"existing")
        self.assertEqual(list(self.root.glob("*.jpg")), [self.output])


if __name__ == "__main__":
    unittest.main()
