"""Invented sample files for the heavy-path tests and the benchmark: text PDFs, a two-column PDF, scanned pictures, a scanned PDF, DOCX with tables,
HEIC, XLSX and PPTX. Every name, address and number is made up (example.com, 555-style or clearly fake ids)."""
from __future__ import annotations

import io

from pdfgen import make_pdf, make_pdf_pages

PERSON = {"name": "Meera Iyer", "email": "meera.iyer@example.com", "phone": "+91 98765 43210"}
FONT_PATHS = ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf", "/Library/Fonts/Arial.ttf"]

LINES = [
    "Meera Iyer",
    "Product Analyst",
    "meera.iyer@example.com | +91 98765 43210 | Pune",
    "Experience",
    "Product Analyst, Harborlight Services, 04/2022 - Present",
    "Associate Analyst, Marigold Consulting, 06/2020 - 03/2022",
    "Skills: SQL, Excel, Python, Dashboards",
]


def text_pdf(lines: list[str] = LINES) -> bytes:
    return make_pdf([{"x": 72, "y": 720 - 18 * i, "size": 12, "text": t} for i, t in enumerate(lines)])


def table_pdf() -> bytes:
    rows = [("Company", "Title", "Dates"), ("Harborlight Services", "Product Analyst", "04/2022 - Present"), ("Marigold Consulting", "Associate Analyst", "06/2020 - 03/2022"), ("Lotus Events", "Intern", "01/2020 - 05/2020")]
    items = [{"x": 72, "y": 740, "size": 16, "text": "Meera Iyer"}, {"x": 72, "y": 718, "size": 11, "text": "meera.iyer@example.com | +91 98765 43210"}, {"x": 72, "y": 690, "size": 13, "text": "Experience"}]
    for r, row in enumerate(rows):
        for c, v in enumerate(row):
            items.append({"x": 72 + c * 170, "y": 660 - r * 22, "size": 11, "text": v})
    return make_pdf(items)


def long_pdf(pages: int = 20) -> bytes:
    body = "Delivered analytics projects for event teams, built dashboards, mentored juniors and reviewed vendor contracts every quarter."
    out = []
    for p in range(pages):
        items = [{"x": 72, "y": 740 - 14 * i, "size": 10, "text": f"{body[: 60 + (i * 7) % 60]} p{p + 1} line {i + 1}"} for i in range(48)]
        out.append(items)
    return make_pdf_pages(out)


def two_column_pdf() -> bytes:
    left = ["Meera Iyer", "meera.iyer@example.com", "+91 98765 43210", "Pune, India", "SKILLS", "SQL", "Excel", "Python", "Dashboards"]
    right = ["EXPERIENCE", "Product Analyst, Harborlight Services", "04/2022 - Present", "Built weekly dashboards for the events team.", "Associate Analyst, Marigold Consulting", "06/2020 - 03/2022", "Cleaned and reported vendor data."]
    items = [{"x": 50, "y": 720 - 20 * i, "size": 11, "text": t} for i, t in enumerate(left)]
    items += [{"x": 320, "y": 720 - 20 * i, "size": 11, "text": t} for i, t in enumerate(right)]
    return make_pdf(items)


def _font(size: int):
    from PIL import ImageFont

    for p in FONT_PATHS:
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            continue
    return ImageFont.load_default(size)


def page_image(lines: list[str] = LINES, size: int = 30, noise: bool = False):
    from PIL import Image, ImageDraw

    im = Image.new("RGB", (1240, 1754), "white")
    d = ImageDraw.Draw(im)
    f = _font(size)
    for i, t in enumerate(lines):
        d.text((90, 110 + i * (size + 22)), t, fill=(20, 20, 20), font=f)
    if noise:
        import random

        rnd = random.Random(7)
        px = im.load()
        for _ in range(9000):
            x, y = rnd.randrange(im.width), rnd.randrange(im.height)
            px[x, y] = (150, 150, 150)
        im = im.rotate(1.2, fillcolor="white")
    return im


def two_column_image():
    """A scanned two column resume page: contact and skills on the left, experience on the right."""
    from PIL import Image, ImageDraw

    im = Image.new("RGB", (1240, 1754), "white")
    d = ImageDraw.Draw(im)
    f = _font(30)
    left = ["Meera Iyer", "meera.iyer@example.com", "+91 98765 43210", "Pune, India", "SKILLS", "SQL", "Excel", "Python", "Dashboards"]
    right = ["EXPERIENCE", "Product Analyst", "Harborlight Services", "04/2022 - Present", "Associate Analyst", "Marigold Consulting", "06/2020 - 03/2022"]
    for i, t in enumerate(left):
        d.text((80, 120 + i * 52), t, fill=(20, 20, 20), font=f)
    for i, t in enumerate(right):
        d.text((700, 120 + i * 52), t, fill=(20, 20, 20), font=f)
    return im


def png(im=None) -> bytes:
    b = io.BytesIO()
    (im or page_image()).save(b, "PNG")
    return b.getvalue()


def jpeg_photo() -> bytes:
    b = io.BytesIO()
    page_image(noise=True).save(b, "JPEG", quality=70)
    return b.getvalue()


def heic() -> bytes:
    import pillow_heif

    pillow_heif.register_heif_opener()
    b = io.BytesIO()
    page_image().save(b, "HEIF", quality=80)
    return b.getvalue()


def scanned_pdf(pages: int = 1) -> bytes:
    b = io.BytesIO()
    ims = [page_image().convert("L") for _ in range(pages)]
    ims[0].save(b, "PDF", save_all=True, append_images=ims[1:], resolution=150)
    return b.getvalue()


def docx_with_table() -> bytes:
    import docx

    d = docx.Document()
    d.add_heading("Meera Iyer", 0)
    d.add_paragraph("meera.iyer@example.com | +91 98765 43210 | Pune")
    d.add_heading("Experience", 1)
    t = d.add_table(rows=3, cols=3)
    t.style = "Table Grid"
    for r, row in enumerate([("Company", "Title", "Dates"), ("Harborlight Services", "Product Analyst", "04/2022 - Present"), ("Marigold Consulting", "Associate Analyst", "06/2020 - 03/2022")]):
        for c, v in enumerate(row):
            t.cell(r, c).text = v
    d.add_paragraph("Skills: SQL, Excel, Python")
    b = io.BytesIO()
    d.save(b)
    return b.getvalue()


def xlsx() -> bytes:
    import openpyxl

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["Name", "Email", "Phone"])
    ws.append(["Meera Iyer", "meera.iyer@example.com", "+91 98765 43210"])
    b = io.BytesIO()
    wb.save(b)
    return b.getvalue()


def pptx() -> bytes:
    import pptx as p

    pr = p.Presentation()
    s = pr.slides.add_slide(pr.slide_layouts[1])
    s.shapes.title.text = "Meera Iyer, Product Analyst"
    s.placeholders[1].text = "meera.iyer@example.com\nSQL, Excel, Python"
    b = io.BytesIO()
    pr.save(b)
    return b.getvalue()


# Redaction / injection samples (invented; Aadhaar-like and PAN-like numbers are not real ids)
PII_TEXT = (
    "Candidate: Rohan Deshmukh. Email rohan.deshmukh@example.com. Mobile +91 91234 56789 (alt 09876543210). "
    "PAN ABCDE1234F, Aadhaar 2345 6789 0123. Address: Flat 4B, Lotus Apartments, MG Road, Pune 411001. "
    "Worked at Harborlight Services in Mumbai. Referee: Sunita Verma, +91-80123-45678, sunita.verma@example.org."
)


def all_samples() -> dict[str, bytes]:
    """Every generated sample by file name (used by dump_samples.py and the benchmark)."""
    out = {
        "text.pdf": text_pdf(),
        "twocol.pdf": two_column_pdf(),
        "table.pdf": table_pdf(),
        "long20.pdf": long_pdf(20),
        "table.docx": docx_with_table(),
        "scan.png": png(),
        "scan2col.png": png(two_column_image()),
        "photo.jpg": jpeg_photo(),
        "scan.pdf": scanned_pdf(),
        "scan.heic": heic(),
        "note.txt": "\n".join(LINES).encode(),
        "cv.html": ("<html><body>" + "".join(f"<p>{x}</p>" for x in LINES) + "</body></html>").encode(),
    }
    for name, fn in (("book.xlsx", xlsx), ("deck.pptx", pptx)):
        try:
            out[name] = fn()
        except Exception:
            pass
    return out


if __name__ == "__main__":
    import sys
    from pathlib import Path

    d = Path(sys.argv[1])
    d.mkdir(parents=True, exist_ok=True)
    for k, v in all_samples().items():
        (d / k).write_bytes(v)
    print("wrote", len(list(d.iterdir())), "files to", d)
