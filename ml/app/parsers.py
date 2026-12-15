"""Document parsing. Order of preference (plan 5.4): Docling for layout, tables and scans when it is installed and the document needs it;
fast direct readers otherwise (pdfminer text layer, python-docx style XML reader); Tesseract OCR for images and scans; LibreOffice for legacy
DOC; small readers for RTF, ODT, HTML and e-mail; Unstructured as an optional last resort. Heavy models load lazily and are shared."""

from __future__ import annotations

import email
import email.policy
import io
import os
import re
import tempfile
import time
import zipfile
from threading import Lock
from typing import Any

from . import hidden, profile, soffice
from .sniff import decode_text, sniff

MAX_BYTES = int(os.environ.get("MAGNET_ML_MAX_MB", "25")) * 1024 * 1024
MAX_PAGES = int(os.environ.get("MAGNET_ML_MAX_PAGES", "30"))
OCR_LANGS = os.environ.get("MAGNET_ML_OCR_LANGS", "eng+hin")
DOCLING_MODE = os.environ.get("MAGNET_ML_DOCLING", "auto").lower()  # auto | always | off (and only with ML_PROFILE heavy)
TIKA_URL = os.environ.get("MAGNET_ML_TIKA_URL", "").rstrip("/")  # optional Apache Tika server (separate container, Apache-2.0)


class ParseError(Exception):
    def __init__(self, message: str, code: str = "unreadable"):
        super().__init__(message)
        self.code = code


_docling = None
_docling_failed = False
_docling_lock = Lock()


def docling_converter():
    """Lazy, shared Docling converter. None when Docling is not installed or switched off."""
    global _docling, _docling_failed
    if _docling is not None or _docling_failed or DOCLING_MODE == "off" or not profile.heavy():
        return _docling
    with _docling_lock:
        if _docling is None and not _docling_failed:
            try:
                from docling.datamodel.base_models import InputFormat
                from docling.datamodel.pipeline_options import PdfPipelineOptions, TesseractCliOcrOptions
                from docling.document_converter import DocumentConverter, PdfFormatOption

                opts = PdfPipelineOptions()
                opts.do_ocr = True
                opts.ocr_options = TesseractCliOcrOptions(lang=OCR_LANGS.split("+"))
                opts.do_table_structure = True
                art = os.environ.get("DOCLING_ARTIFACTS_PATH")
                if art and os.path.isdir(art):
                    opts.artifacts_path = art
                _docling = DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=opts), InputFormat.IMAGE: PdfFormatOption(pipeline_options=opts)})
            except Exception:
                _docling_failed = True
    return _docling


def docling_wanted(mode: str = "auto") -> bool:
    """True when this request may use Docling: heavy profile, Docling installed and not switched off, caller did not ask for fast."""
    return mode != "fast" and DOCLING_MODE != "off" and profile.heavy() and not _docling_failed


def engines() -> dict[str, bool]:
    """What is installed and enabled. Never loads a model."""
    import shutil

    def has(mod: str) -> bool:
        return profile._has(mod)

    return {
        "docling": profile.heavy() and DOCLING_MODE != "off" and has("docling") and not _docling_failed,
        "tesseract": bool(shutil.which("tesseract")),
        "libreoffice": bool(soffice.available()),
        "pdfium": has("pypdfium2"),
        "heif": has("pillow_heif"),
        "unstructured": profile.heavy() and has("unstructured"),
        "tika": bool(TIKA_URL),
    }


def _docling_run(data: bytes, suffix: str) -> dict[str, Any]:
    conv = docling_converter()
    if conv is None:
        raise ParseError("Docling is not available", "no_engine")
    with tempfile.TemporaryDirectory(prefix="mldoc_") as d:
        path = os.path.join(d, "in" + suffix)
        with open(path, "wb") as f:
            f.write(data)
        res = conv.convert(path, max_num_pages=MAX_PAGES)
    doc = res.document
    blocks: list[dict[str, Any]] = []
    for item, _lvl in doc.iterate_items():
        text = getattr(item, "text", None)
        label = str(getattr(item, "label", "text")).split(".")[-1].lower()
        prov = (getattr(item, "prov", None) or [None])[0]
        if label == "table":
            try:
                text = item.export_to_markdown()
            except Exception:
                text = text or ""
        if not text:
            continue
        b: dict[str, Any] = {"type": label, "text": text[:3000], "page": getattr(prov, "page_no", 1) if prov else 1}
        bbox = getattr(prov, "bbox", None) if prov else None
        if bbox is not None:
            b["bbox"] = [round(float(bbox.l), 1), round(float(bbox.b), 1), round(float(bbox.r), 1), round(float(bbox.t), 1)]
        blocks.append(b)
        if len(blocks) >= 2000:
            break
    return {"text": doc.export_to_markdown(), "blocks": blocks, "pages": len(getattr(doc, "pages", {}) or {}) or 1}


def _ocr_image(im: Any) -> tuple[str, float]:
    import pytesseract
    from PIL import ImageOps

    im = ImageOps.exif_transpose(im).convert("L")
    if max(im.size) < 1600:
        k = 1600 / max(im.size)
        im = im.resize((int(im.width * k), int(im.height * k)))
    data = pytesseract.image_to_data(im, lang=OCR_LANGS, config="--psm 3", output_type=pytesseract.Output.DICT)
    words, confs, lines = [], [], {}
    for i, t in enumerate(data["text"]):
        if not t.strip():
            continue
        c = float(data["conf"][i])
        if c >= 0:
            confs.append(c)
        key = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
        lines.setdefault(key, []).append(t)
    text = "\n".join(" ".join(v) for _, v in sorted(lines.items()))
    return text, (sum(confs) / len(confs) / 100 if confs else 0.0)


def parse_image(data: bytes, mode: str = "auto") -> dict[str, Any]:
    from PIL import Image

    try:
        import pillow_heif

        pillow_heif.register_heif_opener()
    except Exception:
        pass
    Image.MAX_IMAGE_PIXELS = 60_000_000
    try:
        im = Image.open(io.BytesIO(data))
        im.load()
    except Exception as e:
        raise ParseError(f"This image could not be opened: {type(e).__name__}") from e
    frames = []
    n = getattr(im, "n_frames", 1)
    for i in range(min(n, 5)):
        im.seek(i)
        frames.append(im.copy())
    texts, confs = [], []
    for fr in frames:
        t, c = _ocr_image(fr)
        texts.append(t)
        confs.append(c)
    text = "\n\n".join(texts).strip()
    # Tesseract is the default for pictures: on the test pages it kept lines and columns in order and was ten times faster than Docling's OCR
    # (docs/ML.md, "Which engine reads what"). Docling reads a picture only when asked (mode "heavy") or when Tesseract found almost nothing.
    if docling_wanted(mode) and len(frames) == 1 and (mode == "heavy" or len(re.sub(r"\s", "", text)) < 40):
        try:
            png = fr_to_png(frames[0])
            d = _docling_run(png, ".png")
            if len(re.sub(r"\s", "", d["text"])) >= len(re.sub(r"\s", "", text)):
                return {"text": d["text"], "parser": "docling+ocr", "blocks": d["blocks"], "pages": 1, "ocr": True, "ocrConfidence": round(confs[0], 3)}
        except ParseError:
            pass
    return {"text": text, "parser": "tesseract", "blocks": [{"type": "ocr", "page": i + 1, "text": t[:3000]} for i, t in enumerate(texts)], "pages": len(frames), "ocr": True, "ocrConfidence": round(sum(confs) / len(confs), 3) if confs else 0.0}


def fr_to_png(im: Any) -> bytes:
    from PIL import ImageOps

    b = io.BytesIO()
    ImageOps.exif_transpose(im).convert("RGB").save(b, "PNG")
    return b.getvalue()


def _ocr_pdf(data: bytes) -> dict[str, Any]:
    import pypdfium2 as pdfium

    pdf = pdfium.PdfDocument(data)
    texts, confs = [], []
    try:
        for i in range(min(len(pdf), MAX_PAGES)):
            with hidden._pdfium_lock:
                im = pdf[i].render(scale=300 / 72).to_pil()
            t, c = _ocr_image(im)
            texts.append(t)
            confs.append(c)
    finally:
        pdf.close()
    return {"text": "\n\n".join(texts).strip(), "blocks": [{"type": "ocr", "page": i + 1, "text": t[:3000]} for i, t in enumerate(texts)], "pages": len(texts), "ocr": True, "ocrConfidence": round(sum(confs) / len(confs), 3) if confs else 0.0}


def parse_pdf(data: bytes, mode: str = "auto") -> dict[str, Any]:
    a = hidden.analyse_pdf(data, MAX_PAGES)
    out: dict[str, Any] = {"findings": a["findings"], "metadata": a["metadata"], "pages": a["pages"], "blocks": a["blocks"], "text": a["visible_text"], "parser": "pdfminer", "ocr": False}
    layer_chars = len(re.sub(r"\s", "", a["layer_text"]))
    if a["pages"] and layer_chars / a["pages"] < 40:
        # no usable text layer: scanned PDF. Tesseract first; Docling when asked (mode "heavy") or when Tesseract found almost nothing
        o = _ocr_pdf(data)
        out.update(o, parser="tesseract")
        if docling_wanted(mode) and docling_converter() is not None and (mode == "heavy" or len(re.sub(r"\s", "", o["text"])) < 40 * max(1, o["pages"])):
            try:
                d = _docling_run(data, ".pdf")
                if len(re.sub(r"\s", "", d["text"])) >= len(re.sub(r"\s", "", o["text"])):
                    out.update(text=d["text"], blocks=d["blocks"], pages=d["pages"], parser="docling+ocr", ocr=True)
            except ParseError:
                pass
        return out
    has_hidden = any(f.kind in ("white_on_white", "tiny_text", "off_page", "not_rendered") for f in a["findings"])
    if not has_hidden and docling_wanted(mode) and (DOCLING_MODE == "always" or mode == "heavy" or a["tables"]) and docling_converter() is not None:
        # Docling reads the whole text layer, hidden words included, so it is only used when nothing was found hidden
        try:
            d = _docling_run(data, ".pdf")
            out.update(text=d["text"], blocks=d["blocks"], parser="docling")
        except ParseError:
            pass
    return out


def _docx_has_tables(data: bytes) -> bool:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            return b"<w:tbl>" in z.read("word/document.xml") or b"<w:tbl " in z.read("word/document.xml")
    except Exception:
        return False


def parse_docx(data: bytes, mode: str = "auto") -> dict[str, Any]:
    a = hidden.analyse_docx(data)
    out = {"findings": a["findings"], "metadata": a["metadata"], "pages": 1, "blocks": a["blocks"], "text": a["visible_text"], "parser": "docx-xml", "ocr": False}
    # Docling reads every run, hidden ones included, so it only takes over when nothing was found hidden
    clean = not a["findings"]
    wants = not out["text"].strip() or (clean and (mode == "heavy" or _docx_has_tables(data)))
    if wants and docling_wanted(mode) and docling_converter() is not None:
        try:
            d = _docling_run(data, ".docx")
            out.update(text=d["text"], blocks=d["blocks"], pages=d["pages"], parser="docling")
        except Exception:
            pass
    return out


def parse_odt(data: bytes) -> dict[str, Any]:
    from lxml import etree

    with zipfile.ZipFile(io.BytesIO(data)) as z:
        if sum(i.file_size for i in z.infolist()) > 200 * 1024 * 1024:
            raise ParseError("document is too large when unpacked", "too_large")
        root = etree.fromstring(z.read("content.xml"), etree.XMLParser(resolve_entities=False, no_network=True))
    ns = {"text": "urn:oasis:names:tc:opendocument:xmlns:text:1.0"}
    paras = ["".join(p.itertext()).strip() for p in root.iter("{%s}p" % ns["text"], "{%s}h" % ns["text"])]
    text = "\n".join(p for p in paras if p)
    return {"findings": [], "metadata": {}, "pages": 1, "blocks": [], "text": text, "parser": "odt-xml", "ocr": False}


def parse_rtf(data: bytes) -> dict[str, Any]:
    from striprtf.striprtf import rtf_to_text

    text = rtf_to_text(decode_text(data), errors="ignore")
    return {"findings": [], "metadata": {}, "pages": 1, "blocks": [], "text": re.sub(r"\n{3,}", "\n\n", text).strip(), "parser": "striprtf", "ocr": False}


def parse_html(data: bytes) -> dict[str, Any]:
    a = hidden.analyse_html(decode_text(data))
    return {"findings": a["findings"], "metadata": {}, "pages": 1, "blocks": [], "text": a["visible_text"], "parser": "html", "ocr": False}


def parse_eml(data: bytes) -> dict[str, Any]:
    msg = email.message_from_bytes(data, policy=email.policy.default)
    meta = {k: str(msg[k])[:300] for k in ("subject", "from", "date") if msg[k]}
    body = msg.get_body(preferencelist=("plain", "html"))
    findings = []
    text = ""
    if body is not None:
        content = body.get_content()
        if body.get_content_type() == "text/html":
            a = hidden.analyse_html(content)
            findings = a["findings"]
            text = a["visible_text"]
        else:
            text = content
    atts = [{"filename": p.get_filename() or "attachment", "contentType": p.get_content_type(), "dataBase64": __import__("base64").b64encode(p.get_payload(decode=True) or b"").decode()} for p in msg.iter_attachments() if (p.get_payload(decode=True) or b"")]
    return {"findings": findings, "metadata": meta, "pages": 1, "blocks": [], "text": text.strip(), "parser": "email", "ocr": False, "attachments": atts[:10]}


def parse_txt(data: bytes) -> dict[str, Any]:
    return {"findings": [], "metadata": {}, "pages": 1, "blocks": [], "text": decode_text(data).strip(), "parser": "text", "ocr": False}


def parse_doc(data: bytes) -> dict[str, Any]:
    try:
        text = soffice.convert_to_text(data, ".doc")
        return {"findings": [], "metadata": {}, "pages": 1, "blocks": [], "text": text.strip(), "parser": "libreoffice", "ocr": False}
    except soffice.ConvertError as e:
        # last resort: pull printable runs out of the OLE container (loses layout, keeps the words)
        runs = re.findall(rb"[\x20-\x7e\xa0-\xff]{6,}", data)
        text = "\n".join(r.decode("latin-1") for r in runs)
        if len(text) < 80:
            raise ParseError(f"This old Word file could not be read: {e}") from e
        return {"findings": [], "metadata": {}, "pages": 1, "blocks": [], "text": text, "parser": "doc-strings", "ocr": False, "warnings": [f"LibreOffice unavailable ({e}); read raw text only"]}


def _tika(data: bytes) -> dict[str, Any]:
    """Apache Tika server (separate container, MAGNET_ML_TIKA_URL). Plain text only; the server is told nothing about the file name."""
    import urllib.request

    if not TIKA_URL:
        raise ParseError("Tika is not configured", "no_engine")
    req = urllib.request.Request(f"{TIKA_URL}/tika", data=data, method="PUT", headers={"Accept": "text/plain", "Content-Type": "application/octet-stream"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            text = r.read(5_000_000).decode("utf-8", "replace")
    except Exception as e:
        raise ParseError(f"Tika could not read this file ({type(e).__name__})", "unreadable") from e
    if not text.strip():
        raise ParseError("Tika found no text in this file", "empty")
    return {"findings": [], "metadata": {}, "pages": 1, "blocks": [], "text": text.strip(), "parser": "tika", "ocr": False}


def _unstructured(data: bytes, filename: str) -> dict[str, Any]:
    """Last resort for odd formats (xlsx, pptx, epub, msg, markdown ...): Unstructured when the heavy profile has it, then Tika when configured."""
    errors: list[str] = []
    if profile.heavy() and profile._has("unstructured"):
        try:
            from unstructured.partition.auto import partition  # type: ignore

            els = partition(file=io.BytesIO(data), metadata_filename=filename or None)
            text = "\n".join(str(e) for e in els).strip()
            if text:
                return {"findings": [], "metadata": {}, "pages": 1, "blocks": [], "text": text, "parser": "unstructured", "ocr": False}
            errors.append("unstructured found no text")
        except Exception as e:
            errors.append(f"unstructured: {type(e).__name__}")
    if TIKA_URL:
        return _tika(data)
    raise ParseError("This file type is not supported" + (f" ({'; '.join(errors)})" if errors else ""), "unsupported")


def parse(data: bytes, filename: str = "", mode: str = "auto") -> dict[str, Any]:
    t0 = time.time()
    if len(data) > MAX_BYTES:
        raise ParseError(f"File is larger than {MAX_BYTES // (1024 * 1024)} MB", "too_large")
    if not data:
        raise ParseError("The file is empty", "empty")
    kind, mime = sniff(data, filename)
    mode = mode if mode in ("auto", "fast", "heavy") else "auto"
    plain = {"odt": parse_odt, "rtf": parse_rtf, "html": parse_html, "eml": parse_eml, "txt": parse_txt, "doc": parse_doc}
    moded = {"pdf": parse_pdf, "docx": parse_docx, "image": parse_image}
    fn = (lambda d: moded[kind](d, mode)) if kind in moded else plain.get(kind)
    try:
        if fn is not None:
            res = fn(data)
        elif kind in ("zip", "unknown"):
            res = _unstructured(data, filename)
        else:
            raise ParseError("This file type is not supported", "unsupported")
    except ParseError:
        raise
    except Exception as e:
        # try the fallback once before giving up
        try:
            res = _unstructured(data, filename)
            res["warnings"] = [f"primary parser failed ({type(e).__name__}); used the fallback"]
        except ParseError:
            raise ParseError(f"This file could not be read ({type(e).__name__})") from e
    res["kind"] = kind
    res["contentType"] = mime
    res["ms"] = int((time.time() - t0) * 1000)
    res["findings"] = [f.as_dict() if hasattr(f, "as_dict") else f for f in res.get("findings", [])]
    res["text"] = res["text"].replace("\x00", "")
    return res
