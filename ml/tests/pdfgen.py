"""Tiny PDF writer for tests: Helvetica text with colour, size and position, plus filled rectangles. Invented content only."""
from __future__ import annotations


def _esc(s: str) -> str:
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def make_pdf(items: list[dict], info: dict[str, str] | None = None, size=(612, 792)) -> bytes:
    ops = []
    for it in items:
        if it.get("rect"):
            x, y, w, h = it["rect"]
            r, g, b = it.get("fill", (0, 0, 0))
            ops.append(f"{r} {g} {b} rg {x} {y} {w} {h} re f")
        else:
            r, g, b = it.get("color", (0, 0, 0))
            ops.append(f"BT /F1 {it.get('size', 11)} Tf {r} {g} {b} rg {it['x']} {it['y']} Td ({_esc(it['text'])}) Tj ET")
    stream = "\n".join(ops).encode("latin-1")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {size[0]} {size[1]}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".encode(),
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    if info:
        objs.append(("<< " + " ".join(f"/{k} ({_esc(v)})" for k, v in info.items()) + " >>").encode())
    out = bytearray(b"%PDF-1.4\n")
    offs = []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += f"{i} 0 obj\n".encode() + o + b"\nendobj\n"
    x = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for o in offs:
        out += f"{o:010d} 00000 n \n".encode()
    trailer = f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R" + (f" /Info {len(objs)} 0 R" if info else "") + f" >>\nstartxref\n{x}\n%%EOF\n"
    out += trailer.encode()
    return bytes(out)


def make_pdf_pages(pages: list[list[dict]], size=(612, 792)) -> bytes:
    """Several pages of the same kind of items as make_pdf (Helvetica text only)."""
    n = len(pages)
    font_obj = 3 + 2 * n
    objs: list[bytes] = [b"<< /Type /Catalog /Pages 2 0 R >>", ("<< /Type /Pages /Kids [" + " ".join(f"{3 + 2 * i} 0 R" for i in range(n)) + f"] /Count {n} >>").encode()]
    for i, items in enumerate(pages):
        ops = []
        for it in items:
            r, g, b = it.get("color", (0, 0, 0))
            ops.append(f"BT /F1 {it.get('size', 11)} Tf {r} {g} {b} rg {it['x']} {it['y']} Td ({_esc(it['text'])}) Tj ET")
        stream = "\n".join(ops).encode("latin-1")
        objs.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {size[0]} {size[1]}] /Contents {4 + 2 * i} 0 R /Resources << /Font << /F1 {font_obj} 0 R >> >> >>".encode())
        objs.append(b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream")
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    out = bytearray(b"%PDF-1.4\n")
    offs = []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += f"{i} 0 obj\n".encode() + o + b"\nendobj\n"
    x = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for o in offs:
        out += f"{o:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{x}\n%%EOF\n".encode()
    return bytes(out)
