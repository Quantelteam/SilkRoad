"""Free-text search: "ищу мотор 312", "servo", "5203-2402-0014".

Matches active offers (sell, trade, give) by the part's brand, name and number
or the name a seller typed, plus STEMShop's products (the list the website
shows, almasu.app/data/stemshop.json, refreshed weekly) with their price and
free stock. Russian and Kazakh part words are mapped to the English names.
"""

import asyncio
import json
import logging
import re
import time
import urllib.request
from concurrent.futures import Future, ThreadPoolExecutor
from urllib.parse import quote

from app import db

STOCK_URL = "https://silkroad-bot.vercel.app/api/stock"
PRODUCTS_URL = "https://almasu.app/data/stemshop.json"
STOCK_COPY_URL = "https://almasu.app/data/stemshop-stock.json"  # daily copy, for when the CRM is down
PRODUCTS_TTL = 6 * 3600
SHOP_SEARCH = "https://www.stemshop.kz/search?q="
PERMALINK = re.compile(r"[A-Za-z0-9_.-]{1,120}")
STOCK_TTL = 600
STOCK_WAIT = 1.5
STOCK_FETCH_TIMEOUT = 25
MAX_LISTINGS = 5
MAX_SHOP = 3

STOPWORDS = {
    "ищу", "ищем", "нужен", "нужна", "нужно", "нужны", "надо", "есть", "у", "кого", "кто", "продаст",
    "продам", "продаю", "куплю", "купим", "обменяю", "отдам", "пожалуйста", "плиз", "pls", "please",
    "срочно", "может", "ли", "и", "или", "на", "для", "с", "в", "из", "мне", "нам", "шт", "штук",
    "керек", "іздеймін", "бар", "ма", "ме", "кімде", "need", "looking", "for", "a", "an", "the",
    "any", "anyone", "has", "have", "wtb", "find",
}

# Stem in the message -> words in the catalog that mean the same.
SYNONYMS = {
    "мотор": ("motor",), "двигат": ("motor",), "движок": ("motor",), "қозғалтқыш": ("motor",),
    "серв": ("servo",), "колес": ("wheel",), "колёс": ("wheel",), "дөңгелек": ("wheel",),
    "омни": ("omni",), "мекану": ("mecanum",), "меканум": ("mecanum",),
    "шестер": ("gear",), "шестерён": ("gear",), "редукт": ("gearbox", "planetary"),
    "подшип": ("bearing",), "канал": ("channel",), "профил": ("channel", "extrusion"),
    "аккум": ("battery",), "батар": ("battery",), "заряд": ("charger",), "датчик": ("sensor",),
    "сенсор": ("sensor",), "камер": ("camera", "webcam"), "хаб": ("hub",), "контрол": ("hub", "controller"),
    "винт": ("screw",), "болт": ("screw",), "гайк": ("nut",), "ремен": ("belt",), "ремн": ("belt",),
    "цеп": ("chain",), "звездоч": ("sprocket",), "шкив": ("pulley",), "вал": ("shaft",),
    "ось": ("shaft", "axle"), "провод": ("cable", "wire"), "кабел": ("cable",), "энкод": ("encoder",),
    "крепл": ("mount", "bracket"), "кронштейн": ("bracket",), "пластин": ("plate",),
    "набор": ("kit", "set"), "цвет": ("color",), "түс": ("color",), "дистанц": ("distance",),
    "расстоян": ("distance",), "касан": ("touch",), "гироскоп": ("gyro", "imu"),
    "зарядк": ("charger",), "пульт": ("gamepad", "controller"), "джойстик": ("gamepad", "controller"),
}

_stock: tuple[float, dict[str, int]] | None = None
_stock_job: Future | None = None
_products: tuple[float, list[dict]] | None = None
_products_job: Future | None = None
_pool = ThreadPoolExecutor(max_workers=2)
_parts: tuple[float, list[dict]] | None = None


def _norm(text: str) -> str:
    return text.lower().replace("ё", "е")


def sku_key(sku: str | None) -> str:
    return re.sub(r"[^a-z0-9]", "", (sku or "").lower())


def query_groups(text: str) -> list[tuple[str, ...]]:
    """Each word becomes a group of alternatives; a listing must match every group."""
    groups = []
    for word in re.findall(r"[\w-]+", _norm(text)):
        word = word.strip("-")
        if len(word) < 2 or word in STOPWORDS:
            continue
        alts = {word}
        for stem, english in SYNONYMS.items():
            if word.startswith(_norm(stem)):
                alts.update(english)
        if re.fullmatch(r"[\d-]{4,}", word):
            alts.add(word.replace("-", ""))
        groups.append(tuple(alts))
    return groups[:6]


def _haystack(*parts: str | None) -> str:
    text = _norm(" ".join(p for p in parts if p))
    return text + " " + re.sub(r"[^a-z0-9]", "", text)


def _matches(groups: list[tuple[str, ...]], haystack: str) -> bool:
    return bool(groups) and all(any(alt in haystack for alt in group) for group in groups)


def _word_hits(groups: list[tuple[str, ...]], name: str) -> int:
    """How many query words appear in the name as whole words, not inside longer ones."""
    words = set(re.findall(r"[a-z0-9]+", _norm(name)))
    return sum(any(alt in words for alt in group) for group in groups)


def _part_haystack(part: dict | None, text: str | None) -> str:
    if part:
        return _haystack(part.get("brand"), part.get("name"), part.get("sku"), part.get("category"))
    return _haystack(text)


def _fetch_stock() -> dict[str, int]:
    try:
        req = urllib.request.Request(STOCK_URL, headers={"User-Agent": "AlmasuBot/1.0"})
        with urllib.request.urlopen(req, timeout=STOCK_FETCH_TIMEOUT) as res:
            data = json.load(res)
    except Exception:
        logging.warning("live STEMShop stock unavailable, using the daily copy")
        req = urllib.request.Request(STOCK_COPY_URL, headers={"User-Agent": "AlmasuBot/1.0"})
        with urllib.request.urlopen(req, timeout=10) as res:
            data = json.load(res)
    return {sku_key(i["sku"]): int(i["qty"]) for i in data.get("items", []) if i.get("sku")}


def _take_finished() -> None:
    global _stock, _stock_job
    if _stock_job is None or not _stock_job.done():
        return
    job, _stock_job = _stock_job, None
    try:
        _stock = (time.monotonic(), job.result())
    except Exception:
        logging.warning("STEMShop stock unavailable for search")


async def shop_stock() -> dict[str, int]:
    """STEMShop stock, cached for 10 minutes. The stock page is fast from the CDN
    cache but takes seconds to rebuild, so it loads in a thread that outlives one
    message: a search waits for it briefly, then answers without shop results."""
    global _stock_job
    _take_finished()
    if _stock and time.monotonic() - _stock[0] < STOCK_TTL:
        return _stock[1]
    if _stock_job is None:
        _stock_job = _pool.submit(_fetch_stock)
    try:
        await asyncio.to_thread(_stock_job.result, STOCK_WAIT)
    except Exception:
        pass
    _take_finished()
    return _stock[1] if _stock else {}


def _fetch_products() -> list[dict]:
    req = urllib.request.Request(PRODUCTS_URL, headers={"User-Agent": "AlmasuBot/1.0"})
    with urllib.request.urlopen(req, timeout=STOCK_FETCH_TIMEOUT) as res:
        data = json.load(res)
    out = []
    for item in data.get("items", []):
        name, slug, price = item.get("t"), item.get("u"), item.get("r")
        if not isinstance(name, str) or not name or not isinstance(slug, str) or not PERMALINK.fullmatch(slug):
            continue
        sku = item.get("s") if isinstance(item.get("s"), str) else ""
        brand = item.get("b") if isinstance(item.get("b"), str) else ""
        out.append({
            "name": name, "brand": brand, "sku": sku,
            "price": price if isinstance(price, int) and 0 < price < 100_000_000 else None,
            "program": item.get("p") if item.get("p") in ("FTC", "FLL") else None,
            "url": f"https://www.stemshop.kz/product/{quote(slug)}",
            "hay": _haystack(brand, name, sku),
        })
    return out


def _take_products() -> None:
    global _products, _products_job
    if _products_job is None or not _products_job.done():
        return
    job, _products_job = _products_job, None
    try:
        _products = (time.monotonic(), job.result())
    except Exception:
        logging.warning("STEMShop product list unavailable for search")


async def shop_products() -> list[dict]:
    """STEMShop's products, cached for 6 hours, loaded the same way as the stock."""
    global _products_job
    _take_products()
    if _products and time.monotonic() - _products[0] < PRODUCTS_TTL:
        return _products[1]
    if _products_job is None:
        _products_job = _pool.submit(_fetch_products)
    try:
        await asyncio.to_thread(_products_job.result, STOCK_WAIT)
    except Exception:
        pass
    _take_products()
    return _products[1] if _products else []


async def _catalog() -> list[dict]:
    global _parts
    if _parts and time.monotonic() - _parts[0] < 3600:
        return _parts[1]
    parts = await db.all_parts()
    _parts = (time.monotonic(), parts)
    return parts


async def find(text: str, country: str = "KZ") -> tuple[list[tuple[str, ...]], list[dict], list[tuple[dict, int | None]]]:
    """(the words searched, matching active offers in the country, matching STEMShop products
    with their free stock or None). Each product is {name, brand, sku, price, url}.
    STEMShop sells in Kazakhstan only."""
    groups = query_groups(text)
    if not groups:
        return groups, [], []
    listings = [l for l in await db.active_offers()
                if (l.get("country") or "KZ") == country
                and _matches(groups, _part_haystack(l.get("have_part"), l.get("have_text")))]
    shop: list[tuple[dict, int | None]] = []
    if country == "KZ":
        products, stock = await asyncio.gather(shop_products(), shop_stock())
        if products:
            hits = [p for p in products if _matches(groups, p["hay"])]
            # In stock first, then whole-word matches, FTC/FLL parts, with a price, shorter names.
            hits.sort(key=lambda p: (not stock.get(sku_key(p["sku"])), -_word_hits(groups, p["name"]),
                                     p["program"] is None, p["price"] is None, len(p["name"])))
            shop = [(p, stock.get(sku_key(p["sku"])) or None) for p in hits[:MAX_SHOP]]
        elif stock:
            # The product list is unavailable: catalog parts STEMShop has in stock, as before.
            for part in await _catalog():
                qty = stock.get(sku_key(part.get("sku")))
                if qty and _matches(groups, _part_haystack(part, None)):
                    shop.append(({"name": part.get("name") or "", "brand": part.get("brand") or "",
                                  "sku": part.get("sku") or "", "price": None,
                                  "url": SHOP_SEARCH + quote(part.get("sku") or "")}, qty))
            shop = shop[:MAX_SHOP]
    return groups, listings[:MAX_LISTINGS], shop
