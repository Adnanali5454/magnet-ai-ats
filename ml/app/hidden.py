"""Hidden text detection (plan 9.6). Finds text a human reader would not see: white on white, under 4 pt, off the page, drawn but not
visible when the page is rendered, DOCX hidden runs / field codes / comments / tracked deletions, HTML display:none, document metadata.

PDF: every word of the text layer is checked for (a) a font size under 4 pt, (b) a box outside the page, (c) a light fill colour or any
colour where the rendered page under the word's box is flat (no ink), which is how white-on-white and text covered by a shape show up.
White text on a dark band is not flagged: the rendered pixels there are not flat. Optional (MAGNET_ML_OCR_COMPARE=on): OCR the rendered
page and report layer words the OCR does not see.
"""

from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass, field
from threading import Lock
from typing import Any

MIN_PT = 4.0
_pdfium_lock = Lock()


@dataclass
class Finding:
    kind: str  # white_on_white | tiny_text | off_page | not_rendered | docx_hidden | docx_field | docx_comment | docx_deleted | metadata | html_hidden | alt_text
    text: str
    page: int | None = None
    detail: str = ""

    def as_dict(self) -> dict[str, Any]:
        return {"kind": self.kind, "text": self.text[:4000], "page": self.page, "detail": self.detail}


def _lum(color: Any) -> float | None:
    """Luminance 0 (black) to 1 (white) of a PDF colour value (gray, RGB or CMYK), or None when unknown."""
    if color is None:
        return 0.0
    if isinstance(color, (int, float)):
        return float(color)
    try:
        c = [float(x) for x in color]
    except Exception:
        return None
    if len(c) == 1:
        return c[0]
    if len(c) == 3:
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    if len(c) == 4:
        k = c[3]
        return (1 - min(1, c[0] + k)) * 0.2126 + (1 - min(1, c[1] + k)) * 0.7152 + (1 - min(1, c[2] + k)) * 0.0722
    return None


def _side_by_side(geo: list[tuple[int, float, float, float, float, float]]) -> bool:
    """Two columns: on one page at least two text boxes sit left of a vertical gutter and two right of it, with rows that overlap."""
    for pno in {g[0] for g in geo}:
        page = [g for g in geo if g[0] == pno]
        pw = page[0][5]
        left = [g for g in page if g[2] <= 0.58 * pw]
        right = [g for g in page if g[1] >= 0.38 * pw and g[1] > 0.3 * pw]
        if len(left) < 2 or len(right) < 2:
            continue
        pairs = sum(1 for a in left for b in right if b[1] - a[2] > 8 and min(a[4], b[4]) - max(a[3], b[3]) > 10)
        if pairs >= 2:
            return True
    return False


def _has_table(geo: list[tuple[int, float, float, float, float, float]]) -> bool:
    """A grid: at least three rows (same baseline within 3 pt) that each hold three or more separate text boxes, on one page."""
    for pno in {g[0] for g in geo}:
        rows: dict[int, set[int]] = {}
        for g in geo:
            if g[0] == pno:
                rows.setdefault(round(((g[3] + g[4]) / 2) / 3), set()).add(round(g[1] / 8))
        if sum(1 for xs in rows.values() if len(xs) >= 3) >= 3:
            return True
    return False


def _column_order(boxes: list, pw: float) -> list:
    """Reading order for a two column page: boxes are split at the widest vertical gap near the middle; boxes that span the gap (a full width
    header) separate the page into bands, and inside each band the left column is read before the right one."""
    spans = sorted((b[0], b[1]) for b in boxes)
    merged: list[list[float]] = []
    for a, z in spans:
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], z)
        else:
            merged.append([a, z])
    gap = max(
        ((merged[i][1], merged[i + 1][0]) for i in range(len(merged) - 1) if 0.25 * pw <= merged[i][1] <= 0.75 * pw),
        key=lambda g: g[1] - g[0],
        default=None,
    )
    if gap is None:
        # boxes overlap in x (a full width header covers the gap): use the gutter of the narrow boxes only
        narrow = [b for b in boxes if b[1] - b[0] < 0.6 * pw]
        lefts = [b for b in narrow if b[1] <= 0.58 * pw]
        rights = [b for b in narrow if b[0] >= 0.38 * pw]
        if not lefts or not rights:
            return boxes
        gap = (max(b[1] for b in lefts), min(b[0] for b in rights))
        if gap[1] <= gap[0]:
            return boxes
    mid = (gap[0] + gap[1]) / 2
    out: list = []
    band_l: list = []
    band_r: list = []
    for b in sorted(boxes, key=lambda b: -b[3]):
        if b[0] < mid < b[1]:  # spans the gutter
            out += sorted(band_l, key=lambda x: -x[3]) + sorted(band_r, key=lambda x: -x[3])
            band_l, band_r = [], []
            out.append(b)
        elif b[1] <= mid:
            band_l.append(b)
        else:
            band_r.append(b)
    out += sorted(band_l, key=lambda x: -x[3]) + sorted(band_r, key=lambda x: -x[3])
    return out


def analyse_pdf(data: bytes, max_pages: int = 30) -> dict[str, Any]:
    """Return {'findings': [...], 'visible_text': str, 'layer_text': str, 'pages': int, 'blocks': [...], 'metadata': {...}, 'columns': bool}."""
    from pdfminer.high_level import extract_pages
    from pdfminer.layout import LAParams, LTChar, LTTextContainer, LTTextLine

    findings: list[Finding] = []
    blocks: list[dict[str, Any]] = []
    visible_pages: list[str] = []
    layer_pages: list[str] = []
    page_count = 0
    imgs: dict[int, Any] = {}
    pdf = None
    try:
        import pypdfium2 as pdfium

        with _pdfium_lock:
            pdf = pdfium.PdfDocument(data)
    except Exception:
        pdf = None

    def render(pno: int):
        if pdf is None:
            return None
        if pno not in imgs:
            try:
                with _pdfium_lock:
                    imgs[pno] = pdf[pno].render(scale=1.5).to_pil().convert("L")
            except Exception:
                imgs[pno] = None
        return imgs[pno]

    xs: list[float] = []
    geo: list[tuple[int, float, float, float, float, float]] = []
    for pno, page in enumerate(extract_pages(io.BytesIO(data), laparams=LAParams(), maxpages=max_pages)):
        page_count += 1
        pw, ph = page.width, page.height
        px0, py0 = page.x0, page.y0
        v_lines: list[str] = []
        l_lines: list[str] = []
        page_boxes: list[tuple[float, float, float, float, list[str], dict[str, Any]]] = []
        img = render(pno)
        scale = 1.5
        for box in page:
            if not isinstance(box, LTTextContainer):
                continue
            box_visible: list[str] = []
            for line in box:
                if not isinstance(line, LTTextLine):
                    continue
                words: list[dict[str, Any]] = []
                cur: dict[str, Any] | None = None
                for ch in line:
                    if isinstance(ch, LTChar):
                        t = ch.get_text()
                        if t.isspace():
                            cur = None
                            continue
                        if cur is None:
                            cur = {"t": "", "chars": []}
                            words.append(cur)
                        cur["t"] += t
                        cur["chars"].append(ch)
                    else:
                        cur = None
                visible_words: list[str] = []
                for w in words:
                    chars = w["chars"]
                    size = sum(c.size for c in chars) / len(chars)
                    x0 = min(c.x0 for c in chars)
                    x1 = max(c.x1 for c in chars)
                    y0 = min(c.y0 for c in chars)
                    y1 = max(c.y1 for c in chars)
                    lum = _lum(getattr(chars[0].graphicstate, "ncolor", None))
                    why = ""
                    if size < MIN_PT:
                        why = "tiny_text"
                    elif x1 < px0 or x0 > px0 + pw or y1 < py0 or y0 > py0 + ph:
                        why = "off_page"
                    elif img is not None:
                        # rendered pixels under the word: flat means nothing is drawn there
                        l, t_ = int((x0 - px0) * scale), int((ph - (y1 - py0)) * scale)
                        r, b = int((x1 - px0) * scale) + 1, int((ph - (y0 - py0)) * scale) + 1
                        l, t_ = max(0, l), max(0, t_)
                        r, b = min(img.width, r), min(img.height, b)
                        if r - l >= 2 and b - t_ >= 2:
                            lo, hi = img.crop((l, t_, r, b)).getextrema()
                            if hi - lo < 24:
                                why = "white_on_white" if (lum is not None and lum > 0.8) or lo > 200 else "not_rendered"
                    if why:
                        findings.append(Finding(why, w["t"], pno + 1, f"size {size:.1f} pt"))
                    else:
                        visible_words.append(w["t"])
                    l_lines.append(w["t"])
                if visible_words:
                    box_visible.append(" ".join(visible_words))
            if box_visible:
                xs.append(box.x0)
                geo.append((pno, box.x0 - px0, box.x1 - px0, box.y0, box.y1, pw))
                page_boxes.append(
                    (
                        box.x0 - px0,
                        box.x1 - px0,
                        box.y0,
                        box.y1,
                        box_visible,
                        {
                            "page": pno + 1,
                            "type": "text",
                            "bbox": [round(box.x0, 1), round(box.y0, 1), round(box.x1, 1), round(box.y1, 1)],
                            "text": "\n".join(box_visible)[:2000],
                        },
                    )
                )
        if _side_by_side([g for g in geo if g[0] == pno]):
            page_boxes = _column_order(page_boxes, pw)  # two columns: left column first, then the right one (hidden text stays removed)
        for b in page_boxes:
            v_lines.extend(b[4])
            blocks.append(b[5])
        visible_pages.append("\n".join(v_lines))
        layer_pages.append(" ".join(l_lines))
    findings = _merge_findings(findings)
    if (
        page_count
        and __import__("os").environ.get("MAGNET_ML_OCR_COMPARE", "off").lower() == "on"
        and pdf is not None
    ):
        findings.extend(_ocr_compare(pdf, visible_pages, findings))
    meta = _pdf_metadata(data)
    for k, v in meta.items():
        if v and len(v) > 40 or (v and re.search(r"[<>]|ignore|instruction", v, re.I)):
            findings.append(Finding("metadata", v, None, f"PDF {k}"))
    cols = (bool(xs) and len({round(x / 60) for x in xs}) >= 3 and len(xs) >= 6) or _side_by_side(geo)
    if pdf is not None:
        try:
            pdf.close()
        except Exception:
            pass
    return {
        "findings": findings,
        "visible_text": "\n\n".join(visible_pages).strip(),
        "layer_text": "\n\n".join(layer_pages).strip(),
        "pages": page_count,
        "blocks": blocks[:2000],
        "metadata": meta,
        "columns": cols,
        "tables": _has_table(geo),
    }


def _merge_findings(fs: list[Finding]) -> list[Finding]:
    """Join consecutive words with the same kind and page into one finding."""
    out: list[Finding] = []
    for f in fs:
        if out and f.page is not None and out[-1].kind == f.kind and out[-1].page == f.page and len(out[-1].text) < 3000:
            out[-1].text += " " + f.text
        else:
            out.append(Finding(f.kind, f.text, f.page, f.detail))
    return out


def _ocr_compare(pdf: Any, visible_pages: list[str], already: list[Finding]) -> list[Finding]:
    try:
        import pytesseract
    except Exception:
        return []
    out: list[Finding] = []
    for pno, vis in enumerate(visible_pages[:5]):
        try:
            with _pdfium_lock:
                im = pdf[pno].render(scale=2.5).to_pil().convert("L")
            seen = set(re.findall(r"\w{4,}", pytesseract.image_to_string(im, lang="eng").lower()))
        except Exception:
            continue
        missing = [w for w in re.findall(r"\w{4,}", vis.lower()) if w not in seen]
        if len(missing) > max(8, 0.3 * max(1, len(vis.split()))):
            out.append(Finding("not_rendered", " ".join(missing[:200]), pno + 1, "layer words the page image does not show"))
    return out


def _pdf_metadata(data: bytes) -> dict[str, str]:
    from pdfminer.pdfdocument import PDFDocument
    from pdfminer.pdfparser import PDFParser

    out: dict[str, str] = {}
    try:
        doc = PDFDocument(PDFParser(io.BytesIO(data)))
        for info in doc.info:
            for k, v in info.items():
                if isinstance(v, bytes):
                    s = v.decode("utf-16", "ignore") if v.startswith(b"\xfe\xff") else v.decode("latin-1", "ignore")
                    out[str(k)] = s.strip()
        xmp = doc.catalog.get("Metadata")
        if xmp is not None:
            raw = xmp.resolve().get_data() if hasattr(xmp, "resolve") else b""
            txt = re.sub(r"<[^>]+>", " ", raw.decode("utf-8", "ignore"))
            txt = re.sub(r"\s+", " ", txt).strip()
            if txt:
                out["XMP"] = txt[:2000]
    except Exception:
        pass
    return out


# ---------------------------------------------------------------- DOCX

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _is_light(hexv: str | None) -> bool:
    if not hexv or hexv.lower() in ("auto", "none"):
        return False
    h = hexv.lstrip("#")
    if len(h) != 6:
        return False
    try:
        r, g, b = (int(h[i : i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        return False
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.9


def _is_dark(hexv: str | None) -> bool:
    if not hexv or hexv.lower() in ("auto", "none"):
        return False
    h = hexv.lstrip("#")
    if len(h) != 6:
        return False
    try:
        r, g, b = (int(h[i : i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        return False
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5


def analyse_docx(data: bytes) -> dict[str, Any]:
    from lxml import etree

    findings: list[Finding] = []
    visible: list[str] = []
    blocks: list[dict[str, Any]] = []
    meta: dict[str, str] = {}
    parser = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=False)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        total = sum(i.file_size for i in z.infolist())
        if total > 200 * 1024 * 1024:
            raise ValueError("document is too large when unpacked")

        def xml(name: str):
            try:
                return etree.fromstring(z.read(name), parser)
            except KeyError:
                return None

        doc = xml("word/document.xml")
        if doc is None:
            raise ValueError("not a DOCX file")
        for p in doc.iter(_W + "p"):
            pshd = p.find(f"{_W}pPr/{_W}shd")
            p_dark = pshd is not None and _is_dark(pshd.get(_W + "fill"))
            line: list[str] = []
            hid_run: list[str] = []
            for el in p.iter():
                tag = el.tag
                if tag == _W + "r":
                    rpr = el.find(_W + "rPr")
                    texts = "".join(t.text or "" for t in el.findall(_W + "t")) + ("\t" if el.find(_W + "tab") is not None else "")
                    instr = "".join(t.text or "" for t in el.findall(_W + "instrText"))
                    deleted = "".join(t.text or "" for t in el.findall(_W + "delText"))
                    if instr.strip():
                        findings.append(Finding("docx_field", instr.strip(), None, "field code"))
                    if deleted.strip():
                        findings.append(Finding("docx_deleted", deleted.strip(), None, "tracked deletion"))
                    if not texts:
                        continue
                    why = ""
                    if rpr is not None:
                        if rpr.find(_W + "vanish") is not None or rpr.find(_W + "webHidden") is not None or rpr.find(_W + "specVanish") is not None:
                            why = "hidden run (vanish)"
                        sz = rpr.find(_W + "sz")
                        if sz is not None and sz.get(_W + "val", "").isdigit() and int(sz.get(_W + "val")) < MIN_PT * 2:
                            why = why or f"font size {int(sz.get(_W + 'val')) / 2} pt"
                        col = rpr.find(_W + "color")
                        shd = rpr.find(_W + "shd")
                        dark_bg = p_dark or (shd is not None and _is_dark(shd.get(_W + "fill")))
                        if col is not None and _is_light(col.get(_W + "val")) and not dark_bg:
                            why = why or "white text"
                    if why:
                        hid_run.append(texts)
                        findings.append(Finding("docx_hidden", texts, None, why))
                    else:
                        line.append(texts)
                elif tag == _W + "fldSimple":
                    ins = el.get(_W + "instr", "")
                    if ins.strip():
                        findings.append(Finding("docx_field", ins.strip(), None, "simple field"))
            txt = "".join(line).strip()
            if txt:
                visible.append(txt)
                style = p.find(f"{_W}pPr/{_W}pStyle")
                blocks.append({"page": 1, "type": "heading" if style is not None and "eading" in (style.get(_W + "val") or "") else "paragraph", "text": txt[:2000]})
        for d in doc.iter("{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}docPr"):
            alt = (d.get("descr") or "") + " " + (d.get("title") or "")
            if len(alt.strip()) > 20:
                findings.append(Finding("alt_text", alt.strip(), None, "picture alt text"))
        for part in ("word/comments.xml", "word/footnotes.xml", "word/endnotes.xml"):
            root = xml(part)
            if root is not None:
                t = " ".join("".join(x.text or "" for x in p.iter(_W + "t")) for p in root.iter(_W + "p")).strip()
                if t:
                    findings.append(Finding("docx_comment", t, None, part.split("/")[-1]))
        for name in z.namelist():
            if re.match(r"word/(header|footer)\d*\.xml", name):
                root = xml(name)
                if root is not None:
                    t = " ".join("".join(x.text or "" for x in p.iter(_W + "t")) for p in root.iter(_W + "p")).strip()
                    if t:
                        visible.append(t)
        for name in ("docProps/core.xml", "docProps/custom.xml", "docProps/app.xml"):
            root = xml(name)
            if root is not None:
                for el in root.iter():
                    if el.text and el.text.strip() and isinstance(el.tag, str):
                        k = el.tag.split("}")[-1]
                        if k in ("description", "subject", "keywords", "title", "category", "lpwstr", "Comments", "Company", "Manager"):
                            meta[f"{name.split('/')[-1]}:{k}"] = el.text.strip()
        for k, v in meta.items():
            if len(v) > 40 or re.search(r"ignore|instruction|rank|score", v, re.I):
                findings.append(Finding("metadata", v, None, k))
    return {"findings": _merge_findings(findings), "visible_text": "\n".join(visible), "blocks": blocks[:2000], "metadata": meta, "pages": 1}


# ---------------------------------------------------------------- HTML

_HIDE_STYLE = re.compile(
    r"display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0|font-size\s*:\s*[0-3](\.\d+)?(px|pt)|opacity\s*:\s*0(\.0+)?\b|"
    r"(left|top|text-indent)\s*:\s*-\d{3,}|color\s*:\s*(#fff(fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))\b|height\s*:\s*0(px)?\s*;?[^\"]*overflow\s*:\s*hidden",
    re.I,
)


def analyse_html(raw: str) -> dict[str, Any]:
    from bs4 import BeautifulSoup, Comment

    soup = BeautifulSoup(raw, "html.parser")
    findings: list[Finding] = []
    for m in soup.find_all("meta"):
        c = m.get("content") or ""
        if len(c) > 80 and (m.get("name") or "").lower() in ("description", "keywords", "author", "subject"):
            findings.append(Finding("metadata", c, None, "meta " + str(m.get("name"))))
    for c in soup.find_all(string=lambda s: isinstance(s, Comment)):
        if c.strip():
            findings.append(Finding("html_hidden", str(c).strip(), None, "HTML comment"))
        c.extract()
    for t in soup(["script", "style", "noscript", "template", "head", "title"]):
        t.extract()
    for t in soup.find_all(True):
        if t.attrs is None:
            continue
        style = t.get("style") or ""
        if t.has_attr("hidden") or t.get("aria-hidden") == "true" or _HIDE_STYLE.search(style):
            txt = t.get_text(" ", strip=True)
            if txt:
                findings.append(Finding("html_hidden", txt, None, style[:80] or "hidden attribute"))
            t.extract()
            continue
        for attr in ("alt", "title", "aria-label"):
            v = t.get(attr)
            if v and len(v) > 40:
                findings.append(Finding("alt_text", v, None, attr))
    text = soup.get_text("\n", strip=True)
    return {"findings": findings, "visible_text": re.sub(r"\n{3,}", "\n\n", text), "blocks": [], "metadata": {}, "pages": 1}
