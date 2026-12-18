"""Downloads STEMShop's public product list into site/data/stemshop.json.

Reads the public storefront JSON of www.stemshop.kz (InSales), one page of 100
products a second. Only what the store shows to every visitor is kept: name,
part number, brand, FIRST program, price, product page and photo. Free stock
stays live from the CRM through the bot's api/stock.

Run from the repository root:  python3 scripts/stemshop_catalog.py
.github/workflows/stemshop-prices.yml runs it every morning and commits the
file when prices change; the website and the bot's search read it.
"""

import json
import re
import time
import urllib.request
from datetime import date
from pathlib import Path

BASE = "https://www.stemshop.kz"
UA = "AlmasuBot/1.0 (+https://almasu.app)"
OUT = Path(__file__).resolve().parent.parent / "site" / "data" / "stemshop.json"
IMAGE_PREFIX = "https://cdn.insales-shop.ru/images/products/"
BRANDS = {
    "gobilda": "goBILDA", "rev robotics": "REV Robotics", "andymark": "AndyMark", "axon": "Axon",
    "swyft": "SWYFT", "studica": "Studica", "tetrix": "TETRIX", "misumi": "MISUMI",
    "offset robotics": "Offset Robotics", "lego education": "LEGO Education", "lego": "LEGO Education",
    "unitree": "Unitree", "robo wunderkind": "Robo Wunderkind", "robowunderkind": "Robo Wunderkind",
    "limelight": "Limelight", "revduo": "REV Robotics", "rev duo": "REV Robotics",
}


def get(path: str) -> dict:
    req = urllib.request.Request(BASE + path, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.load(res)


def brand_of(product: dict) -> str:
    for c in product.get("characteristics") or []:
        key = re.sub(r"[®™\s]+", " ", c.get("title") or "").strip().lower()
        if key in BRANDS:
            return BRANDS[key]
    title = (product.get("title") or "").lower()
    for key, name in BRANDS.items():
        if key in title:
            return name
    return "Other"


def program_of(product: dict) -> str | None:
    words = " ".join(c.get("title") or "" for c in product.get("characteristics") or []).lower()
    words += " " + (product.get("title") or "").lower()
    if "lego league" in words or "lego education" in words or "spike" in words:
        return "FLL"
    if "tech challenge" in words or "ftc" in words:
        return "FTC"
    return None


def image_of(product: dict) -> str | None:
    img = product.get("first_image") or {}
    url = img.get("compact_url") or img.get("medium_url") or img.get("url")
    return url[len(IMAGE_PREFIX):] if isinstance(url, str) and url.startswith(IMAGE_PREFIX) else None


def item(product: dict) -> dict | None:
    variants = product.get("variants") or []
    sku = next((v.get("sku") for v in variants if v.get("sku")), None)
    title = " ".join((product.get("title") or "").split())
    if not title or not product.get("permalink"):
        return None
    try:
        price = round(float(product.get("price_min") or 0))
    except ValueError:
        price = 0
    out = {"t": title[:160], "b": brand_of(product), "u": product["permalink"]}
    if sku:
        out["s"] = sku.strip()[:60]
    program = program_of(product)
    if program:
        out["p"] = program
    if price > 0:
        out["r"] = price
    image = image_of(product)
    if image:
        out["i"] = image
    return out


def main() -> None:
    items, page = [], 1
    while True:
        data = get(f"/collection/all.json?page={page}&page_size=100")
        products = data.get("products") or []
        items += [i for i in map(item, products) if i]
        print(f"page {page}: {len(products)} products, {len(items)} kept of {data.get('count')}")
        if len(products) < 100:
            break
        page += 1
        time.sleep(1)
    seen, unique = set(), []
    for i in items:
        key = i.get("s") or i["u"]
        if key not in seen:
            seen.add(key)
            unique.append(i)
    # A store outage or a broken page must not wipe the catalog: keep the old file
    # if the new list is much shorter (the weekly GitHub Action then fails loudly).
    if OUT.exists():
        before = len(json.loads(OUT.read_text()).get("items") or [])
        if len(unique) < before * 0.8:
            raise SystemExit(f"only {len(unique)} items, had {before}: keeping the old file")
    OUT.write_text(json.dumps({"fetched": date.today().isoformat(), "image": IMAGE_PREFIX, "items": unique},
                              ensure_ascii=False, separators=(",", ":")))
    print(f"wrote {len(unique)} items to {OUT} ({OUT.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
