"""Free-text search: "ищу мотор 312", "servo", "5203-2402-0014".

Matches active offers (sell, trade, give) by the part's brand, name and number
or the name a seller typed, plus catalog parts STEMShop has in stock. Russian
and Kazakh part words are mapped to the English catalog names.
"""

import asyncio
import json
import logging
import re
import time
import urllib.request
from concurrent.futures import Future, ThreadPoolExecutor

from app import db

STOCK_URL = "https://silkroad-bot.vercel.app/api/stock"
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
    "набор": ("kit", "set"),
}

_stock: tuple[float, dict[str, int]] | None = None
_stock_job: Future | None = None
_pool = ThreadPoolExecutor(max_workers=1)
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


def _part_haystack(part: dict | None, text: str | None) -> str:
    if part:
        return _haystack(part.get("brand"), part.get("name"), part.get("sku"), part.get("category"))
    return _haystack(text)


def _fetch_stock() -> dict[str, int]:
    req = urllib.request.Request(STOCK_URL, headers={"User-Agent": "AlmasuBot/1.0"})
    with urllib.request.urlopen(req, timeout=STOCK_FETCH_TIMEOUT) as res:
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


async def _catalog() -> list[dict]:
    global _parts
    if _parts and time.monotonic() - _parts[0] < 3600:
        return _parts[1]
    parts = await db.all_parts()
    _parts = (time.monotonic(), parts)
    return parts


async def find(text: str, country: str = "KZ") -> tuple[list[tuple[str, ...]], list[dict], list[tuple[dict, int]]]:
    """(the words searched, matching active offers in the country, matching parts STEMShop has).
    STEMShop sells in Kazakhstan only."""
    groups = query_groups(text)
    if not groups:
        return groups, [], []
    listings = [l for l in await db.active_offers()
                if (l.get("country") or "KZ") == country
                and _matches(groups, _part_haystack(l.get("have_part"), l.get("have_text")))]
    stock = await shop_stock() if country == "KZ" else {}
    shop = []
    if stock:
        for part in await _catalog():
            qty = stock.get(sku_key(part.get("sku")))
            if qty and _matches(groups, _part_haystack(part, None)):
                shop.append((part, qty))
    return groups, listings[:MAX_LISTINGS], shop[:MAX_SHOP]
