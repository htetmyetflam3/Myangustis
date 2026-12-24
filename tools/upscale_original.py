#!/usr/bin/env python3
"""
Upscale the ORIGINAL jpg to print size with a restoration pipeline.
This keeps the original artwork/pixels (unlike the vector redraw in
assets/happy-new-year-party.svg) and does NOT invent new detail:
  1. non-local-means denoise + bilateral filter  (removes JPEG artefacts)
  2. progressive Lanczos upscale in <=2x stages, mild unsharp per stage
     (avoids the ringing/halos of one-shot 12x Lanczos)
  3. final unsharp polish + slight saturation restore
Output: assets/print/original-upscaled-11700x9953.png  (11700px wide, aspect preserved)
"""
import os
import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "original", "happy-new-year-party.jpg")
OUT = os.path.join(ROOT, "assets", "print", "original-upscaled-11700x9953.png")
TARGET_W = 11700

def unsharp(img, sigma, amount):
    blur = cv2.GaussianBlur(img, (0, 0), sigma)
    return cv2.addWeighted(img, 1.0 + amount, blur, -amount, 0)

def main():
    img = cv2.imread(SRC)
    assert img is not None, SRC
    h0, w0 = img.shape[:2]
    target_h = round(TARGET_W * h0 / w0)
    print(f"source {w0}x{h0} -> target {TARGET_W}x{target_h}")

    # 1) restore: remove JPEG noise/blockiness without melting edges
    img = cv2.fastNlMeansDenoisingColored(img, 6, 6, 7, 21)
    img = cv2.bilateralFilter(img, 5, 30, 5)

    # 2) progressive upscale, sharpening gently at each stage
    while img.shape[1] < TARGET_W:
        step = min(2.0, TARGET_W / img.shape[1])
        nw = round(img.shape[1] * step)
        nh = round(img.shape[0] * step)
        img = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LANCZOS4)
        img = unsharp(img, sigma=1.0, amount=0.30)
        print(f"  stage -> {nw}x{nh}")

    # exact final size (int rounding), then final polish
    img = cv2.resize(img, (TARGET_W, target_h), interpolation=cv2.INTER_LANCZOS4)
    img = unsharp(img, sigma=2.5, amount=0.35)

    # slight saturation restore (JPEG/upscaling dulls colour a touch)
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV).astype(np.float32)
    hsv[..., 1] = np.clip(hsv[..., 1] * 1.05, 0, 255)
    img = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    cv2.imwrite(OUT, img, [cv2.IMWRITE_PNG_COMPRESSION, 6])
    print(f"wrote {OUT} ({os.path.getsize(OUT)/1048576:.1f} MB) size={img.shape[1]}x{img.shape[0]}")

if __name__ == "__main__":
    main()
