"""Content type by file content (magic bytes), never by file name or the type the sender claims."""

from __future__ import annotations

import io
import zipfile

KINDS = ("pdf", "docx", "odt", "doc", "rtf", "html", "eml", "txt", "image", "zip", "unknown")


def sniff(data: bytes, filename: str = "") -> tuple[str, str]:
    """Return (kind, mime). kind is one of KINDS."""
    head = data[:16]
    if head.startswith(b"%PDF-"):
        return "pdf", "application/pdf"
    if head.startswith(b"{\\rtf"):
        return "rtf", "application/rtf"
    if head.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        return "doc", "application/msword"
    if head.startswith(b"\xff\xd8\xff"):
        return "image", "image/jpeg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image", "image/png"
    if head[:4] in (b"II*\x00", b"MM\x00*"):
        return "image", "image/tiff"
    if head[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image", "image/webp"
    if head[:2] == b"BM":
        return "image", "image/bmp"
    if data[4:8] == b"ftyp" and data[8:12] in (b"heic", b"heix", b"mif1", b"msf1", b"heim", b"heis", b"hevc"):
        return "image", "image/heic"
    if head.startswith(b"PK\x03\x04") or head.startswith(b"PK\x05\x06"):
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                names = set(z.namelist())
                if "word/document.xml" in names:
                    return "docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                if "content.xml" in names and "mimetype" in names:
                    mt = z.read("mimetype")[:100].decode("ascii", "ignore")
                    if "opendocument.text" in mt:
                        return "odt", "application/vnd.oasis.opendocument.text"
        except zipfile.BadZipFile:
            return "unknown", "application/octet-stream"
        return "zip", "application/zip"
    sample = data[:4096]
    low = sample.lower()
    if b"<html" in low or b"<!doctype html" in low or b"<body" in low:
        return "html", "text/html"
    if low.startswith((b"from:", b"received:", b"return-path:", b"mime-version:", b"delivered-to:", b"subject:", b"date:")):
        return "eml", "message/rfc822"
    if b"\x00" not in sample[:2048] or sample.startswith((b"\xff\xfe", b"\xfe\xff", b"\xef\xbb\xbf")):
        return "txt", "text/plain"
    return "unknown", "application/octet-stream"


def decode_text(data: bytes) -> str:
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", "replace")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", "replace")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("cp1252", "replace")
