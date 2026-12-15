"""Run inside the magnet-ml container (docker exec -i mlt python - < this file): makes JPEG / HEIC / image-only PDF copies of three scan
pictures, parses every picture with the real /parse code (Tesseract eng+hin) and prints JSON {file: response}. Used to record real OCR output
for tests/ai-evals (no model or network involved)."""
import base64, io, json, sys, time
sys.path.insert(0, "/srv")
import pillow_heif
from PIL import Image
from app import parsers

pillow_heif.register_heif_opener()
files = json.load(sys.stdin)  # {name: base64 png}
out_files = {}
for name, b64 in list(files.items()):
    png = base64.b64decode(b64)
    im = Image.open(io.BytesIO(png)).convert("RGB")
    if name == "scan01.png":
        b = io.BytesIO(); im.save(b, "JPEG", quality=62); out_files["scan01.jpg"] = b.getvalue()
        del files[name]
    elif name == "scan02.png":
        b = io.BytesIO(); im.save(b, "HEIF", quality=55); out_files["scan02.heic"] = b.getvalue()
        del files[name]
    elif name == "scan03.png":
        b = io.BytesIO(); im.save(b, "PDF", resolution=150); out_files["scan03.pdf"] = b.getvalue()
        del files[name]
for name, b64 in files.items():
    out_files[name] = base64.b64decode(b64)
res = {}
for name, data in sorted(out_files.items()):
    t = time.time()
    r = parsers.parse(data, name)
    r["findings"] = [f if isinstance(f, dict) else f.as_dict() for f in r.get("findings", [])]
    res[name] = {"text": r["text"], "pages": r.get("pages", 1), "ocr": r.get("ocr", False), "ocrConfidence": r.get("ocrConfidence"), "parser": r.get("parser"), "kind": r.get("kind"), "ms": int((time.time() - t) * 1000), "hidden": r["findings"]}
sys.stdout.write(json.dumps({"parsed": res, "files": {k: base64.b64encode(v).decode() for k, v in out_files.items() if not k.endswith(".png")}}))
