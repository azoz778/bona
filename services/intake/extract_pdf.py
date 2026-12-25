#!/usr/bin/env python3
"""Bona intake — PDF text + image extraction (PyMuPDF).

Run through uv so no system install is needed:

    uv run --with pymupdf==2.3 --with pillow python services/intake/extract_pdf.py <in.pdf> <outdir>

Writes candidate images to <outdir>/images/NNN.<ext> and prints one JSON object on
stdout:

    {
      "ok": true,
      "pages": 12,
      "encrypted": false,
      "meta": {...},                       # PDF metadata (title/author/producer)
      "pageText": ["page 1 text", ...],    # per page, whitespace-collapsed
      "text": "all pages joined",
      "embeddedImageCount": 41,            # before filtering
      "rendered": false,                   # true when pages were rasterised
      "links": [{"page": 9, "uri": "https://maps.app.goo.gl/..."}],  # hyperlink annotations

      "candidates": [
        { "index": 0, "file": "images/000.jpg", "abs": "/…/000.jpg",
          "width": 1600, "height": 1067, "page": 2, "source": "embedded",
          "sha256": "…", "bytes": 412233,
          "flattened": true }               # only present when a soft mask was composited onto white
      ]
    }

With `--mode pages` it does something else entirely: it renders EVERY page as a readable
JPEG (long side <= 1600 px by default) into <outdir>/pages/ and prints
{"ok": true, "pages": n, "mode": "pages", "pageImages": [{page, file, abs, width, height}]}.
That mode exists for brochures with no text layer — the AI reads the page images instead.
`--pages 1,3,5` renders only those pages, `--page-dir crops` puts them somewhere else, and
`--render-min-short-side` / `--render-max-pixels` raise the resolution for the pages photo
regions are cropped out of (a 1080x10449 pt "story" page is useless at 166x1600).

With `--mode views` it renders the same pages FOR LOOKING AT: a page whose aspect ratio is
more extreme than --view-max-aspect is cut into overlapping slices first, because a single
render of a 1:9.7 page is a 166 px wide sliver by the time it reaches the model. Each view
carries the normalised page rectangle it covers, so a box the model draws on a slice maps
back onto the page:
{"ok": true, "mode": "views", "views": [{id, page, slice, slices, file, abs, width, height,
                                         x0, y0, x1, y1}]}

Decompression-bomb caps: an embedded bitmap over MAX_PIXELS (50 MP) is dropped in usable()
BEFORE any Pixmap is built, its soft mask is flattened only when the mask's own dictionary says it
is within the same cap and it is not JPEG 2000, whose codestream sets its own size (mask_fits —
otherwise the raw stream is kept), and every page render is
clamped to a long side in pixels (RENDER_LONG_SIDE) whatever DPI is asked for.

Memory discipline (2026-09-06, after bona-intake was OOM-killed inside its 1 GB cgroup on the
Sadana and Al Shati brochures): ONE page is rendered at a time, every Pixmap is written
straight to disk with `Pixmap.save()` instead of being materialised as a bytes object first,
it is dropped the moment the file is on disk, and MuPDF's own object store — which caches the
decoded source bitmap of a flattened page, 76 MB for the Sadana cover alone — is emptied after
every page (`TOOLS.store_shrink(100)`). On top of that RENDER_MAX_PIXELS is a hard per-render
pixel budget (12 MP): a 1080x10449 pt "story" page renders 1114x10776 instead of 1600x15481.
Measured on the Sadana brochure: peak RSS 374 MB -> 233 MB. Flattening a soft-masked image
onto white (flatten_on_white) costs about 10 bytes per pixel at its peak (RGB + mask + output)
and each intermediate is released as soon as it is used, so only one image's worth is live.

Never raises for a bad PDF: prints {"ok": false, "error": "..."} and exits 1.
The caller (lib/pdf.mjs) is responsible for the default-deny classification.
"""
from __future__ import annotations

import argparse
import collections
import hashlib
import io
import json
import os
import re
import sys
import unicodedata

MIN_SIDE_DEFAULT = 700
MIN_SHORT_SIDE = 420
MIN_PIXELS = 700 * 450          # drop banners/strips that pass one side but carry no scene
MAX_PIXELS = 50_000_000         # decompression-bomb cap: never build a Pixmap bigger than this
FLAT_RATIO = 0.015              # below this a bitmap is a logo/wordmark, never a photograph
FLAT_MIN_COLOURS = 32
MAX_CANDIDATES = 40
MAX_LINKS = 200                 # hyperlink annotations returned; a brochure has a handful
MAX_LINK_LEN = 2000             # a URI longer than this is not a map link
MAX_PAGES = 60
RENDER_DPI = 150
RENDER_THRESHOLD = 3            # < this many usable embedded images -> rasterise pages
RENDER_LONG_SIDE = 2000         # hard cap on a rendered page's long side, in pixels
PAGE_READ_LONG_SIDE = 1600      # page renders handed to the AI to READ (--mode pages)
VIEW_LONG_SIDE = 1600           # a view the model looks at (--mode views)
VIEW_MAX_ASPECT = 2.2           # beyond this a page is sliced before it is rendered
VIEW_TARGET_ASPECT = 1.45       # what each slice of a sliced page aims for
VIEW_OVERLAP = 0.06             # slices overlap, so a photo on a seam is whole in one of them
MAX_VIEWS = 40                  # hard cap on how many images one --mode views run produces
RENDER_MAX_PIXELS = 12_000_000  # hard per-render pixel budget: a render is scaled down until it fits


def free_store() -> None:
    """Empty MuPDF's object store.

    MuPDF caches the DECODED source bitmap of everything it has drawn. A brochure page that
    is one flattened picture carries a 1620x15675 JPEG — 76 MB once decoded — and rendering
    the next page does not drop it. Emptying the store after every page is what keeps a
    multi-page render flat instead of cumulative.
    """
    try:
        import pymupdf  # noqa: PLC0415
        pymupdf.TOOLS.store_shrink(100)
    except Exception:
        pass


def save_pixmap(pix, path: str, quality: int = 90) -> None:
    """Write a Pixmap straight to disk.

    `pix.tobytes("jpg")` builds the whole encoded image as a Python bytes object first, so a
    24 MP page costs the raw samples AND the encoded copy at the same time. Pixmap.save()
    streams it out instead.
    """
    pix.save(path, jpg_quality=quality)


def xref_int(doc, xref: int, key: str) -> int | None:
    """An integer entry of a PDF object's dictionary, read without decoding its stream, or None."""
    try:
        kind, value = doc.xref_get_key(xref, key)
        return int(value) if kind == "int" else None
    except Exception:
        return None


def jpx_filtered(doc, xref: int) -> bool:
    """Is this stream JPEG 2000 (a /JPXDecode filter, alone or in a filter array)? An unreadable
    Filter counts as one: the caller then does not decode."""
    try:
        kind, value = doc.xref_get_key(xref, "Filter")
    except Exception:
        return True
    return kind in ("name", "array") and "JPXDecode" in str(value)


def mask_fits(doc, smask_xref: int, max_pixels: int = MAX_PIXELS) -> bool:
    """May this soft mask be decoded? Only when its dictionary declares a Width and a Height whose
    product is within `max_pixels` — the cap usable() puts on the image itself. The image is checked
    before it is decoded, but its mask is a separate object with its own size: a small picture can
    carry a 60000x60000 mask, and Pixmap(doc, xref) would build all of it. No readable size = no
    decode (the image keeps its raw stream). Never a JPXDecode mask: a JPEG 2000 stream decodes to the
    size in its own codestream and ignores the declared Width/Height, so the dictionary cannot bound it
    (a mask declaring 900x700 decoded 3000x3000)."""
    if jpx_filtered(doc, smask_xref):
        return False
    w, h = xref_int(doc, smask_xref, "Width"), xref_int(doc, smask_xref, "Height")
    return w is not None and h is not None and w > 0 and h > 0 and w * h <= max_pixels


def flatten_on_white(doc, image_bytes: bytes, smask_xref: int) -> bytes | None:
    """PNG bytes of an image (its raw stream) composited over white using its soft mask, or None.

    Straight alpha (rgb*a + white*(1-a)) via Pillow's paste with an "L" mask: MuPDF's
    Pixmap(base, mask) is PREMULTIPLIED, which Pillow would treat as straight and darken every
    semi-transparent pixel. Gray / CMYK bases go through RGB first, a mask of another size is
    resized, and every intermediate is released as soon as it has been used. Pillow is imported
    lazily so a pyCmd without it keeps the old behaviour (raw stream). A mask over MAX_PIXELS (by its
    own dictionary, mask_fits) is never decoded: None, and the raw stream is kept.
    """
    if not mask_fits(doc, smask_xref):
        return None
    try:
        import pymupdf  # noqa: PLC0415
        from PIL import Image  # noqa: PLC0415
        # Decoded from the stream, NOT Pixmap(doc, xref): colour_ratio() shrinks the doc's
        # cached pixmap in place, which then no longer matches the mask's size.
        base = pymupdf.Pixmap(image_bytes)
        if base.alpha:
            base = pymupdf.Pixmap(base, 0)                # drop alpha; the mask supplies it
        if base.n != 3:                                   # gray / CMYK / other -> RGB
            base = pymupdf.Pixmap(pymupdf.csRGB, base)
        size = (base.width, base.height)
        rgb = Image.frombytes("RGB", size, base.samples)  # samples read once
        base = None
        m = pymupdf.Pixmap(doc, smask_xref)
        if m.n != 1:
            return None
        alpha = Image.frombytes("L", (m.width, m.height), m.samples)
        m = None
        if alpha.size != size:                            # PDF allows a differently sized SMask
            alpha = alpha.resize(size)
        out = Image.new("RGB", size, (255, 255, 255))
        out.paste(rgb, (0, 0), alpha)                     # straight alpha: rgb*a + white*(1-a)
        rgb = alpha = None
        buf = io.BytesIO()
        out.save(buf, "PNG")
        out = None
        return buf.getvalue()
    except Exception:
        return None
    finally:
        free_store()


def collapse(s: str) -> str:
    return re.sub(r"[ \t ]+", " ", (s or "")).strip()


def usable(width: int, height: int, min_side: int) -> bool:
    # Longest side carries the resolution; the short side only has to be big enough
    # to survive a 1920px hero crop. Portrait brochure photos (e.g. 649x1190) count.
    if max(width, height) < min_side or min(width, height) < MIN_SHORT_SIDE:
        return False
    if width * height < MIN_PIXELS:
        return False
    # Decompression bomb: a 60000x60000 "image" would be 10 GB once PyMuPDF builds the
    # Pixmap. Checked HERE, before colour_ratio() or extract_image() ever touch it.
    if width * height > MAX_PIXELS:
        return False
    ar = width / height if height else 0
    # Logos/banners/rules: absurdly wide or tall crops are never property photos.
    return 0.28 <= ar <= 4.0


def render_zoom(width_pt: float, height_pt: float, dpi: int, long_side: int,
                min_short_side: int = 0, max_pixels: int = 0) -> float:
    """Zoom for `dpi`, capped at `long_side` px, floored at `min_short_side` px, and then
    scaled back until the render fits `max_pixels`.

    The floor is what makes a "story" page usable: 1080x10449 pt at long_side=3000 is
    310x3000, and nothing croppable survives that. Asking for a 1600 px SHORT side gives
    1600x15476 instead — which is what the page's own bitmap actually holds.
    """
    long_pt = max(width_pt, height_pt) or 1.0
    short_pt = min(width_pt, height_pt) or 1.0
    zoom = dpi / 72.0
    if long_side and long_pt * zoom > long_side:
        zoom = long_side / long_pt
    if min_short_side and short_pt * zoom < min_short_side:
        zoom = min_short_side / short_pt
    if max_pixels and (width_pt * zoom) * (height_pt * zoom) > max_pixels:
        zoom = (max_pixels / (width_pt * height_pt)) ** 0.5
    return zoom


def render_matrix(page, dpi: int, long_side: int, min_short_side: int = 0,
                  max_pixels: int = RENDER_MAX_PIXELS):
    """Zoom for `dpi`, clamped so the rendered page never exceeds `long_side` pixels."""
    import pymupdf
    rect = page.rect
    zoom = render_zoom(rect.width, rect.height, dpi, long_side, min_short_side, max_pixels)
    return pymupdf.Matrix(zoom, zoom)


def clip_matrix(clip, dpi: int, long_side: int, max_pixels: int = RENDER_MAX_PIXELS):
    """render_matrix for part of a page (a view slice): same caps, measured on the clip."""
    import pymupdf
    zoom = render_zoom(clip.width, clip.height, dpi, long_side, 0, max_pixels)
    return pymupdf.Matrix(zoom, zoom)


def view_rects(width_pt: float, height_pt: float, max_aspect: float = VIEW_MAX_ASPECT,
               target: float = VIEW_TARGET_ASPECT, overlap: float = VIEW_OVERLAP):
    """Normalised page rectangles to render as separate views.

    One rectangle (the whole page) unless the page is more extreme than `max_aspect`, in
    which case it is cut along its long axis into overlapping slices of roughly `target`.
    """
    import math
    w = width_pt or 1.0
    h = height_pt or 1.0
    tall = h / w
    wide = w / h
    if tall > max_aspect:
        n = min(MAX_VIEWS, max(2, math.ceil(tall / target)))
        step = 1.0 / n
        out = []
        for i in range(n):
            y0 = max(0.0, i * step - overlap * step)
            y1 = min(1.0, (i + 1) * step + overlap * step)
            out.append((0.0, y0, 1.0, y1))
        return out
    if wide > max_aspect:
        n = min(MAX_VIEWS, max(2, math.ceil(wide / target)))
        step = 1.0 / n
        out = []
        for i in range(n):
            x0 = max(0.0, i * step - overlap * step)
            x1 = min(1.0, (i + 1) * step + overlap * step)
            out.append((x0, 0.0, x1, 1.0))
        return out
    return [(0.0, 0.0, 1.0, 1.0)]


def wanted_pages(spec: str, pages: int) -> list[int]:
    """`--pages "1,3,5"` -> [0, 2, 4]; empty -> every page."""
    if not spec:
        return list(range(pages))
    out = []
    for part in str(spec).replace(" ", "").split(","):
        if not part:
            continue
        try:
            n = int(part)
        except ValueError:
            continue
        if 1 <= n <= pages and (n - 1) not in out:
            out.append(n - 1)
    return out


def placement_coverage(page, xref: int):
    """How much of the page this image is drawn over, 0..1 (None when it cannot be told).

    A brochure page exported as one flattened picture covers 1.0 of its page — that, not a
    guess about the pixels, is what marks a candidate as a page-sized composite.
    """
    try:
        rects = page.get_image_rects(xref)
    except Exception:
        return None
    if not rects:
        return None
    area = page.rect.width * page.rect.height
    if area <= 0:
        return None
    biggest = max(rects, key=lambda r: r.width * r.height)
    return round(min(1.0, (biggest.width * biggest.height) / area), 4)


def repeat_coverage(page, info):
    """placement_coverage() for a repeat of a kept picture past the candidate cap, with nothing decoded (r7 #8, r8 #7).

    `info` is the image's get_images(full=True) item. get_image_rects() builds a Pixmap of the image and hashes every
    image on the page at full size, so an image the page draws itself (info[-1] == 0) is placed by its resource name in
    the page's content stream instead: one JM_image_reporter() pass per page (the pass get_image_bbox() makes), cached
    on the page object, lists the draws it sees with their names and decodes nothing. Like placement_coverage(), the
    LARGEST draw of the name counts: a picture drawn small, then over the page, is a whole page. The pass does not see a
    draw through a tiling pattern (a WeasyPrint CSS background), in an annotation's appearance stream (/AP) or inside a
    form XObject with no /Resources of its own: a kept picture also drawn one of those ways is placed by its other
    draws only, so its coverage can come out low (0.23-0.25 against a true 1.0; no owner PDF does this, Claude r8
    NB10). The pass knows draws by name only, inside form XObjects too, and it also lists draws on an OFF
    optional-content layer, so it is used only when no other get_images() item on the page carries the name (the
    page's names are counted once, r9 #4) and the document has no optional content. Otherwise (an image drawn inside a
    form XObject, a shared name, any layer), on an exception, or with no usable rect, placement_coverage() places it.
    """
    if info[-1] == 0:
        try:
            placed = getattr(page, "_bona_placed", None)
            if placed is None:
                page._bona_placed = {}  # until the pass succeeds: every repeat on the page goes to placement_coverage()
                if not page.parent.get_ocgs():
                    import pymupdf  # noqa: PLC0415
                    names = collections.Counter(x[7] for x in page.get_images(full=True))
                    draws = {}
                    for name, quad in pymupdf.JM_image_reporter(page._pdf_page()):
                        draws.setdefault(name, []).append(pymupdf.Quad(quad).rect)
                    page._bona_placed = {n: rects for n, rects in draws.items() if names[n] == 1}
                placed = page._bona_placed
            rects = [r for r in placed.get(info[7], ()) if not r.is_empty and not r.is_infinite]
            area = page.rect.width * page.rect.height
            if rects and area > 0:
                r = max(rects, key=lambda r: r.width * r.height)
                return round(min(1.0, (r.width * r.height) / area), 4)
        except Exception:
            pass
    return placement_coverage(page, info[0])


def raw_key(doc, xref: int, smask: int, meta=()) -> str | None:
    """sha256 of an image's raw (still compressed) stream, its dictionary, and its soft mask's raw stream, or None.

    Nothing is decoded. Past the candidate cap this is how a picture is known as a repeat of a kept one (r6 #7). `meta`
    is info[2:6] of its get_images(full=True) item (width, height, bits per component, colour-space name), hashed with
    its /Decode after the raw bytes: the same bytes under another dictionary are another picture (r7 #8).
    """
    try:
        raw = doc.xref_stream_raw(xref)
        if not raw:
            return None
        h = hashlib.sha256(raw)
        h.update(b"\0" + repr(tuple(meta)).encode() + b"\0" + repr(doc.xref_get_key(xref, "Decode")).encode())
        if smask:
            h.update(b"\0" + (doc.xref_stream_raw(smask) or b""))
        return h.hexdigest()
    except Exception:
        return None


def colour_ratio(doc, xref: int):
    """Distinct colours in a <=64px thumbnail / its pixel count.

    Measured on real brochures: brand logos and wordmarks score ~0.0004–0.003,
    QR codes ~0.03, photographs and renders 0.05–1.0. Anything under
    FLAT_RATIO is flat vector art, not a photo of a property.
    Returns (distinct, sampled, ratio) or None when the image cannot be decoded.
    """
    try:
        import pymupdf
        pix = pymupdf.Pixmap(doc, xref)
        if pix.colorspace is None:
            return None
        if pix.n > 3:
            pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
        while max(pix.width, pix.height) > 64:
            pix.shrink(1)
        samples, n = pix.samples, pix.n
        colours = {samples[i:i + n] for i in range(0, len(samples) - n + 1, n)}
        sampled = max(1, pix.width * pix.height)
        return len(colours), sampled, len(colours) / sampled
    except Exception:
        return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf")
    ap.add_argument("outdir")
    ap.add_argument("--min-side", type=int, default=MIN_SIDE_DEFAULT)
    ap.add_argument("--max-candidates", type=int, default=MAX_CANDIDATES)
    ap.add_argument("--max-pages", type=int, default=MAX_PAGES)
    ap.add_argument("--render-dpi", type=int, default=RENDER_DPI)
    ap.add_argument("--render-long-side", type=int, default=RENDER_LONG_SIDE)
    ap.add_argument("--render-min-short-side", type=int, default=0,
                    help="floor on the SHORT side of a page render (--mode pages); 0 = no floor")
    ap.add_argument("--render-max-pixels", type=int, default=RENDER_MAX_PIXELS)
    ap.add_argument("--page-dir", default="pages", help="subdirectory of outdir for --mode pages")
    ap.add_argument("--pages", default="", help="1-based page numbers to render, comma separated")
    ap.add_argument("--view-long-side", type=int, default=VIEW_LONG_SIDE)
    ap.add_argument("--view-max-aspect", type=float, default=VIEW_MAX_ASPECT)
    ap.add_argument("--view-dir", default=os.path.join("regions", "views"))
    ap.add_argument("--mode", choices=("full", "pages", "views"), default="full",
                    help="full = text + candidate photos; pages = render pages; views = render pages sliced for looking at")
    args = ap.parse_args()

    try:
        import pymupdf  # noqa: PLC0415
    except Exception as exc:  # pragma: no cover - environment problem
        # No JSON line: this says nothing about the PDF, so the caller tries it again (lib/pdf.mjs runScript).
        print(f"pymupdf unavailable: {exc}", file=sys.stderr)
        return 1

    img_dir = os.path.join(args.outdir, "images")
    os.makedirs(img_dir, exist_ok=True)

    try:
        doc = pymupdf.open(args.pdf)
    except Exception as exc:
        # `error` is sent to the WhatsApp group (its Arabic is in lib/messages.mjs REJECTED_AR). The library's own words
        # name the file's path on this machine: `detail`, for the journal only.
        print(json.dumps({"ok": False, "error": "the PDF cannot be opened. Please send the file again.", "detail": str(exc)}))
        return 1

    if doc.needs_pass:
        print(json.dumps({"ok": False, "error": "PDF is password protected"}))
        return 1

    pages = doc.page_count
    if pages > args.max_pages:
        print(json.dumps({"ok": False, "error": f"{pages} pages exceeds the {args.max_pages}-page limit"}))
        return 1

    page_text = []
    page_sizes = []
    for i in range(pages):
        try:
            page_text.append(collapse(doc[i].get_text()))
        except Exception:
            page_text.append("")
        try:
            rect = doc[i].rect
            page_sizes.append({"page": i + 1, "width": round(rect.width, 2), "height": round(rect.height, 2)})
        except Exception:
            page_sizes.append({"page": i + 1, "width": 0, "height": 0})

    if args.mode == "pages":
        # Every page as a readable JPEG, for a brochure with no text layer. Nothing is
        # classified here: the caller hands these to the AI gate, which decides.
        # The same mode, with --page-dir/--pages/--render-min-short-side, renders the few
        # pages photo regions are cropped out of, at the resolution the crops need.
        rel_dir = args.page_dir or "pages"
        page_dir = os.path.join(args.outdir, rel_dir)
        os.makedirs(page_dir, exist_ok=True)
        page_images = []
        long_side = args.render_long_side or PAGE_READ_LONG_SIDE
        for i in wanted_pages(args.pages, pages):
            # ONE page at a time: render it, write it, drop it, empty MuPDF's store. Nothing
            # from page n is still resident when page n+1 is rendered.
            pix = None
            try:
                page = doc[i]
                matrix = render_matrix(page, args.render_dpi, long_side,
                                       args.render_min_short_side, args.render_max_pixels)
                pix = page.get_pixmap(matrix=matrix, alpha=False)
                name = f"{i + 1:03d}.jpg"
                path = os.path.join(page_dir, name)
                save_pixmap(pix, path)
                page_images.append({
                    "page": i + 1,
                    "file": os.path.join(rel_dir, name),
                    "abs": os.path.abspath(path),
                    "width": pix.width,
                    "height": pix.height,
                })
            except Exception:
                continue
            finally:
                pix = None
                free_store()
        doc.close()
        print(json.dumps({"ok": True, "pages": pages, "mode": "pages", "pageImages": page_images}, ensure_ascii=False))
        return 0

    if args.mode == "views":
        # Pages rendered FOR LOOKING AT, sliced when the page is too long to read whole.
        # Every view says which normalised slice of its page it is, so a box drawn on it
        # maps back onto the page (lib/photo-regions.mjs does that mapping).
        import pymupdf as _pymupdf  # noqa: PLC0415
        view_dir = os.path.join(args.outdir, args.view_dir)
        os.makedirs(view_dir, exist_ok=True)
        views = []
        for i in wanted_pages(args.pages, pages):
            if len(views) >= MAX_VIEWS:
                break
            try:
                page = doc[i]
            except Exception:
                continue
            rect = page.rect
            rects = view_rects(rect.width, rect.height, args.view_max_aspect)
            for k, (x0, y0, x1, y1) in enumerate(rects):
                if len(views) >= MAX_VIEWS:
                    break
                clip = _pymupdf.Rect(
                    rect.x0 + rect.width * x0, rect.y0 + rect.height * y0,
                    rect.x0 + rect.width * x1, rect.y0 + rect.height * y1,
                )
                try:
                    matrix = clip_matrix(clip, args.render_dpi, args.view_long_side, args.render_max_pixels)
                    pix = page.get_pixmap(matrix=matrix, clip=clip, alpha=False)
                    name = f"{i + 1:03d}-{k + 1:02d}.jpg"
                    path = os.path.join(view_dir, name)
                    save_pixmap(pix, path)
                    width, height = pix.width, pix.height
                except Exception:
                    pix = None
                    free_store()
                    continue
                views.append({
                    "id": len(views),
                    "page": i + 1,
                    "slice": k + 1,
                    "slices": len(rects),
                    "file": os.path.join(args.view_dir, name),
                    "abs": os.path.abspath(path),
                    "width": width,
                    "height": height,
                    "x0": round(x0, 6), "y0": round(y0, 6),
                    "x1": round(x1, 6), "y1": round(y1, 6),
                })
                # Every slice of a long page redraws the same 76 MB source bitmap; without
                # this the store keeps each one and the process grows slice by slice.
                pix = None
                free_store()
        doc.close()
        print(json.dumps({"ok": True, "pages": pages, "mode": "views", "views": views}, ensure_ascii=False))
        return 0

    seen: dict[str, int] = {}      # sha256 -> candidate index
    raw_seen: dict[str, int] = {}  # raw_key() of a kept or matched image -> candidate index (r6 #7)
    xref_seen: dict[int, int] = {}  # xref of a kept or matched image -> candidate index (r6 #7)
    raw_memo: dict[int, str | None] = {}  # past the cap: xref -> its raw_key(), hashed once per picture (r7 #8)
    candidates = []
    embedded_total = 0

    def add(data: bytes, ext: str, width: int, height: int, page: int, source: str,
            colours: int | None = None, coverage: float | None = None,
            flattened: bool = False) -> int | None:
        """The index of the candidate these bytes were kept as or matched, or None past the cap."""
        digest = hashlib.sha256(data).hexdigest()
        if digest in seen:
            # The same bitmap drawn again: it keeps its LARGEST coverage. A whole-page picture first seen as a
            # small preview is still a whole page, and never a floor plan (claude.mjs, r3 #6).
            first = candidates[seen[digest]]
            if coverage is not None and (first["coverage"] is None or coverage > first["coverage"]):
                first["coverage"] = coverage
            return seen[digest]
        if len(candidates) >= args.max_candidates:
            # The cap counts NEW pictures only. The embedded loop stops every picture past the cap before it gets
            # here (r6 #7); this stays as a backstop.
            return None
        seen[digest] = len(candidates)
        idx = len(candidates)
        name = f"{idx:03d}.{ext}"
        path = os.path.join(img_dir, name)
        with open(path, "wb") as fh:
            fh.write(data)
        candidates.append({
            "index": idx,
            "file": os.path.join("images", name),
            "abs": os.path.abspath(path),
            "width": width,
            "height": height,
            "page": page,
            "source": source,
            "sha256": digest,
            "bytes": len(data),
            "colours": colours,
            # Fraction of its page this bitmap is drawn over. 1.0 = the page IS this
            # picture, which is what a designed deck exported page-by-page looks like.
            "coverage": coverage,
            **({"flattened": True} if flattened else {}),
        })
        return idx

    for i in range(pages):
        try:
            page = doc[i]  # loaded once per page; past the cap every repeat on it is placed on this one object
            images = page.get_images(full=True)
        except Exception:
            images = []
        embedded_total += len(images)
        for info in images:
            xref = info[0]
            if len(candidates) >= args.max_candidates:
                # Past the cap a picture costs nothing unless it repeats a kept one, known by its xref or by its raw
                # (still compressed) bytes and dictionary, hashed once per xref. Then only its placement is looked up,
                # and the kept candidate keeps its LARGEST coverage (r5 #8). Nothing is extracted, decoded or flattened
                # past the cap (r6 #7). A repeat the page draws itself, under a name no other image on the page carries,
                # in a document with no optional content, is placed by its largest draw under that name with nothing
                # decoded (one content-stream pass per page); any other repeat is placed by placement_coverage(), which
                # decodes it and hashes the page's images (r7 #8, r8 #7).
                k = xref_seen.get(xref)
                if k is None:
                    if xref not in raw_memo:
                        raw_memo[xref] = raw_key(doc, xref, info[1], info[2:6])
                    k = raw_seen.get(raw_memo[xref])
                if k is not None:
                    cov = repeat_coverage(page, info)
                    first = candidates[k]
                    if cov is not None and (first["coverage"] is None or cov > first["coverage"]):
                        first["coverage"] = cov
                continue
            try:
                ext_img = doc.extract_image(xref)
            except Exception:
                continue
            w, h = int(ext_img.get("width") or 0), int(ext_img.get("height") or 0)
            if not usable(w, h, args.min_side):
                continue
            stats = colour_ratio(doc, xref)
            if stats and (stats[2] < FLAT_RATIO or stats[0] < FLAT_MIN_COLOURS):
                continue  # brand logo / wordmark / flat vector art
            ext = (ext_img.get("ext") or "png").lower()
            if ext not in ("jpg", "jpeg", "png", "webp", "tiff", "bmp"):
                ext = "png"
            data = ext_img["image"]
            flat = None  # set only for an image with a soft mask; read for every image below
            if info[1]:
                # The image has a soft mask (transparency). extract_image() returns only the
                # colour stream, which shows as BLACK where the picture is transparent: floor
                # plans came out as black boxes. Composite onto white instead.
                flat = flatten_on_white(doc, data, info[1])
                if flat:
                    data, ext = flat, "png"
            # Below the cap each placement gets a page of its own, as before r7 #8. A page kept across its images
            # hashes them all at the first placement, before colour_ratio() shrinks the next one's cached Pixmap in
            # place, and that one then matches nothing: 30 of 40 coverages came out null on a 60-page gallery.
            k = add(data, ext, w, h, i + 1, "embedded", stats[0] if stats else None,
                    placement_coverage(doc[i], xref), flattened=bool(flat))
            if k is not None:
                xref_seen.setdefault(xref, k)
                key = raw_key(doc, xref, info[1], info[2:6])
                if key:
                    raw_seen.setdefault(key, k)
            ext_img = data = flat = None
        # colour_ratio() builds a Pixmap per candidate and MuPDF keeps every one of them in
        # its store; a 40-image brochure would otherwise carry all of them to the end.
        free_store()

    rendered = False
    if len(candidates) < RENDER_THRESHOLD:
        # Image-heavy design PDFs (Canva/Illustrator) often carry one flattened bitmap
        # per page, or vector art we cannot extract — rasterise instead.
        rendered = True
        candidates = []
        seen.clear()
        for i in range(min(pages, args.max_candidates)):
            pix = None
            try:
                page = doc[i]
                pix = page.get_pixmap(matrix=render_matrix(page, args.render_dpi, args.render_long_side), alpha=False)
                # add() dedupes on the sha256 of the bytes, so this one render does have to
                # exist as bytes — but only one at a time, and the Pixmap goes immediately.
                data = pix.tobytes("jpg")
                width, height = pix.width, pix.height
                pix = None
                add(data, "jpg", width, height, i + 1, "render", None, 1.0)
                data = None
            except Exception:
                continue
            finally:
                pix = None
                free_store()

    # Hyperlink annotations. A brochure rarely prints coordinates, but it very often hides
    # a Google Maps link behind a "location" page — that is where a real pin comes from.
    # Collected raw (page number + URI, deduplicated, capped); lib/geo.mjs decides which,
    # if any, is the property.
    links = []
    seen_uri = set()
    for i in range(pages):
        try:
            page_links = doc[i].get_links()
        except Exception:
            continue
        for lnk in page_links:
            uri = lnk.get("uri")
            if not uri or not isinstance(uri, str) or len(uri) > MAX_LINK_LEN:
                continue
            key = (i + 1, uri)
            if key in seen_uri:
                continue
            seen_uri.add(key)
            links.append({"page": i + 1, "uri": uri})
            if len(links) >= MAX_LINKS:
                break
        if len(links) >= MAX_LINKS:
            break

    meta = {k: collapse(str(v)) for k, v in (doc.metadata or {}).items() if v}
    doc.close()

    print(json.dumps({
        "ok": True,
        "pages": pages,
        "encrypted": False,
        "meta": meta,
        "pageText": page_text,
        "pageSizes": page_sizes,
        "text": collapse("\n".join(page_text)),
        "embeddedImageCount": embedded_total,
        "rendered": rendered,
        "links": links,
        "candidates": candidates,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
