"""Capture a JPEG frame or a short video clip from a supported camera source."""

import argparse
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit


class CaptureError(RuntimeError):
    """A frame could not be captured."""


def input_options(source: str, kind: str, transport: str) -> list[str]:
    if kind == "usb":
        if sys.platform == "win32":
            return ["-f", "dshow", "-i", f"video={source}"]
        if sys.platform.startswith("linux"):
            return ["-f", "v4l2", "-i", source]
        raise CaptureError("USB capture is supported on Windows and Linux.")
    if kind == "file":
        path = Path(source).resolve()
        if not path.is_file():
            raise CaptureError("Video file does not exist.")
        return ["-i", str(path)]
    try:
        url = urlsplit(source)
        valid = url.scheme in {"rtsp", "rtsps", "http", "https"} and bool(url.hostname)
    except ValueError:
        valid = False
    if not valid:
        raise CaptureError("Expected an RTSP, RTSPS, HTTP or HTTPS video URL.")
    options = ["-rtsp_transport", transport] if url.scheme in {"rtsp", "rtsps"} else []
    return [*options, "-i", source]


def capture_frame(
    source: str,
    output: Path,
    *,
    kind: str,
    timeout: float = 15,
    transport: str = "tcp",
) -> None:
    """Replace the destination atomically after successfully encoding a JPEG."""
    _capture(
        source, output, kind, timeout, transport,
        ["-frames:v", "1", "-c:v", "mjpeg", "-threads", "1", "-f", "image2", "-update", "1"],
        ".jpg",
    )


def record_clip(
    source: str,
    output: Path,
    *,
    kind: str,
    duration: float,
    timeout: float | None = None,
    transport: str = "tcp",
) -> None:
    """Record up to five minutes into a local video-only MP4 for testing."""
    if not math.isfinite(duration) or not 0 < duration <= 300:
        raise CaptureError("Clip duration must be greater than 0 and at most 300 seconds.")
    if output.suffix.lower() != ".mp4":
        raise CaptureError("Clip output must have an .mp4 extension.")
    _capture(
        source, output, kind, duration + 15 if timeout is None else timeout, transport,
        [
            "-t", str(duration), "-c:v", "libx264", "-preset", "ultrafast",
            "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-pix_fmt", "yuv420p",
            "-threads", "2", "-movflags", "+faststart", "-abort_on", "empty_output",
            "-f", "mp4",
        ],
        ".mp4",
    )


def _capture(
    source: str,
    output: Path,
    kind: str,
    timeout: float,
    transport: str,
    encoding: list[str],
    suffix: str,
) -> None:
    if not math.isfinite(timeout) or timeout <= 0:
        raise CaptureError("Timeout must be a finite positive number.")
    options = input_options(source, kind, transport)
    output = output.resolve()
    if kind == "file" and Path(source).resolve() == output:
        raise CaptureError("Input and output must be different files.")
    try:
        with tempfile.NamedTemporaryFile(dir=output.parent, suffix=suffix, delete=False) as file:
            temporary = Path(file.name)
        try:
            result = subprocess.run(
                [
                    "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
                    *options, "-map", "0:v:0", "-an", "-sn", "-dn", *encoding,
                    "-y", str(temporary),
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=timeout,
                check=False,
            )
            if result.returncode or temporary.stat().st_size == 0:
                raise CaptureError("FFmpeg could not produce video output. Check the source and access.")
            temporary.replace(output)
        finally:
            temporary.unlink(missing_ok=True)
    except subprocess.TimeoutExpired:
        raise CaptureError(f"Capture did not finish within {timeout:g} seconds.") from None
    except FileNotFoundError:
        raise CaptureError("FFmpeg or the output directory is missing.") from None
    except OSError:
        raise CaptureError("Could not write the output or start FFmpeg.") from None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("file", "url", "usb"))
    parser.add_argument("output", type=Path)
    parser.add_argument("--source", help="File, device or password-free stream URL")
    parser.add_argument("--timeout", type=float, help="Maximum wall-clock capture time in seconds")
    parser.add_argument("--duration", type=float, help="Record a video-only MP4 of up to N seconds")
    parser.add_argument("--transport", choices=("tcp", "udp"), default="tcp")
    args = parser.parse_args()
    source = args.source if args.source is not None else os.environ.get("RESTO_CAMERA_SOURCE")
    if not source:
        parser.error("Provide --source or RESTO_CAMERA_SOURCE.")
    try:
        if args.duration is None:
            timeout = 15 if args.timeout is None else args.timeout
            capture_frame(source, args.output, kind=args.kind, timeout=timeout, transport=args.transport)
        else:
            record_clip(
                source, args.output, kind=args.kind, duration=args.duration,
                timeout=args.timeout, transport=args.transport,
            )
    except CaptureError as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
