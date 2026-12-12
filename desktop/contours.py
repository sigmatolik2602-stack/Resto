"""Convert detector regions into optional foreground contours with GrabCut."""

import json
import sys
import cv2
import numpy as np


def segment(frame, box):
    height, width = frame.shape[:2]
    left = max(0, min(width, int(box["left"])))
    right = max(left, min(width, int(box["right"])))
    top = max(0, min(height, int(box["top"])))
    bottom = max(top, min(height, int(box["bottom"])))
    bw, bh = right - left, bottom - top
    if min(bw, bh) < 8:
        return []

    # Add context and a guaranteed background rim for the graph cut.
    margin = max(4, int(min(bw, bh) * .15))
    x = max(0, left - margin)
    y = max(0, top - margin)
    image = frame[y:min(height, bottom + margin), x:min(width, right + margin)]
    image = cv2.copyMakeBorder(image, 2, 2, 2, 2, cv2.BORDER_REPLICATE)
    scale = min(1, 192 / max(image.shape[:2]))
    if scale < 1:
        image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    mask = np.zeros(image.shape[:2], np.uint8)
    rect = tuple(int(value * scale) for value in (left - x + 2, top - y + 2, bw, bh))
    ry, rx = mask.shape
    ax, ay = max(1, rect[0]), max(1, rect[1])
    rect = ax, ay, min(rect[2], rx - ax - 1), min(rect[3], ry - ay - 1)
    if min(rect[2:]) < 4:
        return []
    try:
        cv2.grabCut(image, mask, rect, None, None, 2, cv2.GC_INIT_WITH_RECT)
    except cv2.error:
        return []
    foreground = np.uint8((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD))
    contours, _ = cv2.findContours(foreground, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return []
    contour = max(contours, key=cv2.contourArea)
    area = cv2.contourArea(contour) / (rect[2] * rect[3])
    if area < .12 or area > .94:
        return []
    simplified = cv2.approxPolyDP(contour, max(1, cv2.arcLength(contour, True) * .009), True)
    return [[round(px / scale + x - 2, 1), round(py / scale + y - 2, 1)]
            for px, py in simplified.reshape(-1, 2)] if len(simplified) >= 3 else []


def main():
    cv2.setNumThreads(1)
    metadata = json.loads(sys.stdin.buffer.readline())
    size = metadata["size"]
    pixels = sys.stdin.buffer.read(size * size * 4)
    rgba = np.frombuffer(pixels, dtype=np.uint8).reshape(size, size, 4)
    frame = cv2.cvtColor(rgba, cv2.COLOR_RGBA2BGR)
    print(json.dumps([segment(frame, box) for box in metadata["detections"]]))


if __name__ == "__main__":
    main()
