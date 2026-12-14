"""A listing from one message: "продаю мотор goBILDA 312 за 15000".

`parse` reads the kind (sell, trade, give), the price and the condition, and
`match_part` finds the catalog part the rest of the words describe. Nothing
here talks to Telegram, so it is easy to test.
"""

import math
import re

from app.search import _haystack, _norm, query_groups, sku_key

MAX_TEXT = 80

INTENT = re.compile(
    r"^\W*(продаю|продам|продаем|продаём|продается|продаётся|продаются|в\s+продаже|отдам|отдаю|отдаем|отдаём|"
    r"даром|бесплатно|обменяю|меняю|меняем|обмен|сатамын|сатамыз|сатылады|сатылым|айырбас|айырбастаймын|тегін|"
    r"wts|selling|sell|for\s+sale|giving\s+away|give\s+away|trade|trading|swap)(?![\w-])",
    re.IGNORECASE)
# Kazakh puts the verb last: "goBILDA мотор сатамын 15000".
INTENT_KK = re.compile(r"(?<!\w)(сатамын|сатамыз|сатылады|айырбастаймын|айырбастаймыз|тегін\s+беремін)(?!\w)",
                       re.IGNORECASE)
GIVE = re.compile(r"отда|даром|бесплатн|тегін|giv|free", re.IGNORECASE)
TRADE = re.compile(r"обмен|меня|айырбас|trad|swap", re.IGNORECASE)

# Words that describe the deal, not the part.
DEAL_WORDS = {
    "продаю", "продам", "продаем", "продаём", "продается", "продаётся", "продаются", "продаже", "отдам", "отдаю",
    "отдаем", "отдаём", "даром", "бесплатно", "обменяю", "меняю", "меняем", "обмен", "сатамын", "сатамыз",
    "сатылады", "сатылым", "айырбас", "айырбастаймын", "тегін", "wts", "selling", "sell", "sale", "giving",
    "give", "away", "trade", "trading", "swap", "free", "за", "цена", "цене", "ценой", "price", "баға", "бағасы",
    "тг", "тенге", "kzt", "tg", "baht", "thb", "тыс", "тысяч", "состояние", "состоянии", "сост", "новый", "новая", "новое",
    "новые", "новом", "новенький", "new", "бу", "used", "жаңа", "беремін", "тегін", "идеальное", "идеальном", "отличное",
    "отличном", "хорошее", "хорошем", "рабочий", "рабочая", "рабочее", "работает", "почти", "сломан",
    "сломана", "сломано", "сломанный", "broken", "сынған", "торг", "уместен", "договорная", "срочно",
    "шт", "штук", "штуки", "pcs", "дана", "астана", "алматы", "астане", "самовывоз", "доставка",
    "пишите", "лс", "dm", "в", "по", "есть", "очень", "мало", "один", "одна", "раз",
}

PRICE_UNIT = re.compile(r"(?<![\w-])(\d{1,3}(?:[  ]\d{3})+|\d+(?:[.,]\d+)?)\s*(к|k|тыс\.?|тысяч)(?![\w])",
                        re.IGNORECASE)
PRICE_CUR = re.compile(r"(?<![\w-])(\d{1,3}(?:[  ]\d{3})+|\d+)\s*(₸|тг|тенге|kzt|tg|฿|บาท|baht|thb)(?![\w])", re.IGNORECASE)
PRICE_WORD = re.compile(r"(?:за|цена|price|баға(?:сы)?)\s*:?\s*(\d{1,3}(?:[  ]\d{3})+|\d+)(?![\w-])",
                        re.IGNORECASE)
# A bare number may be a price, unless it is part of a part number or a measure.
BARE = re.compile(r"(?<![\w#.,:/-])(\d{1,3}(?:[  ]\d{3})+|\d{3,9})(?![\w.,:/-])"
                  r"(?!\s*(?:rpm|об|мм|mm|см|cm|зуб|t\b|шт|pcs|дана|x|х|кг|kg|г\b|g\b|v\b|в\b|mah|мач|%))",
                  re.IGNORECASE)
NEGOTIABLE = re.compile(r"договорн|торг|келісім|negotiable|obo", re.IGNORECASE)
NEW = re.compile(r"(?<!\w)(нов|new\b|жаңа|запечатан|sealed)", re.IGNORECASE)
BROKEN = re.compile(r"сломан|не\s+работ|неисправ|broken|сынған|на\s+запчаст", re.IGNORECASE)
USED = re.compile(r"(?<!\w)(б/у|бу\b|б\.у|used|пользован|рабоч|почти\s+нов)", re.IGNORECASE)

MIN_BARE_PRICE = 500
MAX_PRICE = 100_000_000


def _intent(text: str) -> tuple[str, str] | None:
    """(the offer word, the rest of the message)."""
    m = INTENT.match(text)
    if m:
        return m.group(1), text[m.end():]
    m = INTENT_KK.search(text.split("\n")[0])
    if m:
        return m.group(1), text[:m.start()] + " " + text[m.end():]
    return None


def is_offer(text: str | None) -> bool:
    return _intent(text or "") is not None


def _int(raw: str) -> int:
    return int(re.sub(r"\D", "", raw))


def _price(text: str) -> tuple[int | None, str]:
    """The price and the text without it. A bare number is a guess, and only taken
    when nothing says "тг" or "за"."""
    for pattern in (PRICE_UNIT, PRICE_CUR, PRICE_WORD):
        m = pattern.search(text)
        if not m:
            continue
        if pattern is PRICE_UNIT:
            value = int(round(float(m.group(1).replace(" ", "").replace(" ", "").replace(",", ".")) * 1000))
        else:
            value = _int(m.group(1))
        if 0 < value <= MAX_PRICE:
            return value, text[:m.start()] + " " + text[m.end():]
    return None, text


def _bare_prices(text: str) -> list[tuple[int, str]]:
    """Bare numbers that could be a price: (value, as written)."""
    out = []
    for m in BARE.finditer(text):
        value = _int(m.group(1))
        if MIN_BARE_PRICE <= value <= MAX_PRICE:
            out.append((value, m.group(1)))
    return out


def _condition(text: str) -> str | None:
    if BROKEN.search(text):
        return "broken"
    if USED.search(text):
        return "used"
    if NEW.search(text):
        return "new"
    return None


def _clean(text: str) -> str:
    """The words that may name the part."""
    words = []
    for word in re.findall(r"[\w/.-]+", text):
        bare = _norm(word).strip(".-/")
        if not bare or bare in DEAL_WORDS or bare in ("б/у", "б.у"):
            continue
        words.append(word.strip(".,"))
    return " ".join(words)


def parse(text: str) -> dict | None:
    """{type, price_kzt, condition, have, want, bare} or None when the message isn't an offer.

    `have` and `want` are the words naming the parts; `bare` are numbers that
    may be the price (see `pick_price`)."""
    found = _intent(text or "")
    if not found:
        return None
    word, body = found
    kind = "give" if GIVE.search(word) else "trade" if TRADE.search(word) else "sell"
    body = body.split("\n\n")[0]  # a long post: the first paragraph names the part

    price = None
    if kind == "sell":
        price, body = _price(body)
    condition = _condition(body)

    want = ""
    if kind == "trade":
        parts = re.split(r"\s(?:на|on|for|into)\s", body, maxsplit=1, flags=re.IGNORECASE)
        if len(parts) == 2:
            body, want = parts
    bare = _bare_prices(body) if kind == "sell" and price is None and not NEGOTIABLE.search(body) else []
    return {
        "type": kind,
        "price_kzt": price,
        "condition": condition,
        "have": _clean(body)[:MAX_TEXT],
        "want": _clean(want)[:MAX_TEXT],
        "bare": bare,
    }


def _is_number(group: tuple[str, ...]) -> bool:
    return all(alt.isdigit() for alt in group)


def match_part(text: str, parts: list[dict], limit: int = 6) -> list[dict]:
    """Catalog parts the words describe, best first. Empty when nothing fits well."""
    groups = query_groups(text)
    if not groups:
        return []
    compact = re.sub(r"[^a-z0-9]", "", _norm(text))
    scored = []
    for part in parts:
        hay = _haystack(part.get("brand"), part.get("name"), part.get("sku"))
        category = _haystack(part.get("category"))
        sku = sku_key(part.get("sku"))
        if len(sku) >= 5 and sku in compact:
            scored.append((1000, -len(hay), part))
            continue
        named = [g for g in groups if any(alt in hay for alt in g)]
        hits = named + [g for g in groups if g not in named and any(alt in category for alt in g)]
        if not named:
            continue
        # A number that matches nothing is probably the price or a count.
        counted = [g for g in groups if not _is_number(g) or g in hits]
        if len(hits) < math.ceil(len(counted) * 0.6):
            continue
        if len(hits) == 1 and len(counted) > 1:
            continue
        if not any(not _is_number(g) for g in hits):
            continue  # a number alone ("312") says too little
        score = len(named) * 10 + (len(hits) - len(named)) * 4 - (len(counted) - len(hits)) * 3
        scored.append((score, -len(hay), part))
    scored.sort(key=lambda s: (s[0], s[1]), reverse=True)
    return [part for _, _, part in scored[:limit]]


def pick_price(bare: list[tuple[int, str]], part: dict | None) -> int | None:
    """The last bare number that isn't part of the part's own name ("312 RPM")."""
    hay = _haystack(part.get("brand"), part.get("name"), part.get("sku")) if part else ""
    for value, raw in reversed(bare):
        digits = re.sub(r"\D", "", raw)
        if part and re.search(rf"(?<!\d){digits}(?!\d)", hay):
            continue
        return value
    return None
