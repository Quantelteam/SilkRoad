"""Posting from the website (api/web.py): checks and actions for signed-in sellers.

The browser signs in with Google through Supabase Auth and sends its access
token. The token is checked with Supabase on every request; everything the
browser sends is validated here, and only then written with the service key.
"""

import base64
import json
import logging
import re
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from aiogram import Bot

from app import db
from app.config import settings

KINDS = ("trade", "sell", "wanted", "give")
CONDITIONS = ("new", "used", "broken")
PROGRAMS = ("FTC", "FLL")
# Posting from the website (Google sign-in) is for Thailand only; Kazakhstan posts through the bot.
COUNTRIES = ("TH",)
CONTACT_RE = {
    "line": re.compile(r"^[A-Za-z0-9._-]{2,40}$"),
    "instagram": re.compile(r"^[A-Za-z0-9._]{1,30}$"),
    "telegram": re.compile(r"^[A-Za-z][A-Za-z0-9_]{4,31}$"),
    "phone": re.compile(r"^\+?[0-9][0-9 -]{6,18}$"),
}
MAX_TEXT = 80
MAX_NOTE = 300
MAX_PRICE = 100_000_000
MAX_PHOTOS = 3
MAX_PHOTO_BYTES = 1_500_000
MAX_ACTIVE = 30
MAX_PER_DAY = 10


class Problem(Exception):
    """A request the API refuses: (HTTP status, short code the site translates)."""

    def __init__(self, status: int, code: str):
        super().__init__(code)
        self.status = status
        self.code = code


def verify_token(token: str) -> dict:
    """The signed-in Supabase user for this access token, or Problem(401)."""
    if not token or len(token) > 4096:
        raise Problem(401, "signin")
    req = urllib.request.Request(f"{settings.supabase_url}/auth/v1/user", headers={
        "apikey": settings.supabase_service_key, "Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=8) as res:
            user = json.load(res)
    except urllib.error.HTTPError as err:
        raise Problem(401, "signin") from err
    if not isinstance(user, dict) or not user.get("id"):
        raise Problem(401, "signin")
    return user


def _text(value, low: int, high: int, code: str) -> str:
    if not isinstance(value, str):
        raise Problem(400, code)
    value = " ".join(value.split())
    if not low <= len(value) <= high:
        raise Problem(400, code)
    return value


def _choice(value, options: tuple, code: str):
    if value not in options:
        raise Problem(400, code)
    return value


def contact_url(kind: str, value: str) -> str | None:
    """A link to the contact, for buttons. Phones have none (Telegram buttons can't dial)."""
    if kind == "line":
        return f"https://line.me/ti/p/~{value}"
    if kind == "instagram":
        return f"https://instagram.com/{value}"
    if kind == "telegram":
        return f"https://t.me/{value}"
    return None


def _profile_out(row: dict | None) -> dict | None:
    if not row:
        return None
    keys = ("name", "contact_kind", "contact", "program", "country", "city")
    return {k: row.get(k) for k in keys}


def _listing_out(row: dict) -> dict:
    side = row.get("want_part") if row["type"] == "wanted" else row.get("have_part")
    text = row.get("want_text") if row["type"] == "wanted" else row.get("have_text")
    title = f"{side.get('brand') or ''} {side['name']}".strip() if side else text
    return {"id": row["id"], "type": row["type"], "title": title or "-", "price": row.get("price_kzt"),
            "condition": row.get("condition"), "created_at": row.get("created_at"),
            "photo": (row.get("photos") or [None])[0], "country": row.get("country") or "KZ"}


async def me(user: dict) -> dict:
    profile = await db.get_web_seller(user["id"])
    listings = [_listing_out(r) for r in await db.web_listings(user["id"])] if profile else []
    meta = user.get("user_metadata") or {}
    return {"email": user.get("email"), "suggested_name": meta.get("full_name") or meta.get("name"),
            "profile": _profile_out(profile), "listings": listings}


async def save_profile(user: dict, body: dict) -> dict:
    kind = _choice(body.get("contact_kind"), tuple(CONTACT_RE), "contact")
    contact = body.get("contact")
    contact = contact.strip().lstrip("@") if isinstance(contact, str) else ""
    if not CONTACT_RE[kind].match(contact):
        raise Problem(400, "contact")
    row = await db.save_web_seller({
        "auth_id": user["id"],
        "email": user.get("email"),
        "name": _text(body.get("name"), 2, 60, "name"),
        "contact_kind": kind,
        "contact": contact,
        "program": _choice(body.get("program"), PROGRAMS, "program"),
        "country": _choice(body.get("country"), COUNTRIES, "country"),
        "city": _text(body.get("city"), 2, 40, "city"),
    })
    return {"profile": _profile_out(row)}


async def _part(value) -> dict | None:
    """A catalog part the site picked, found by part number or by name and brand."""
    if not isinstance(value, dict):
        return None
    sku = value.get("sku")
    if isinstance(sku, str) and 3 <= len(sku) <= 60:
        part = await db.find_part_by_sku(sku)
        if part:
            return part
    name, brand = value.get("name"), value.get("brand")
    if isinstance(name, str) and 2 <= len(name) <= 200 and (brand is None or isinstance(brand, str)):
        return await db.find_part_by_name(name, brand or None)
    return None


def _photos(value) -> list[bytes]:
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > MAX_PHOTOS:
        raise Problem(400, "photos")
    out = []
    for item in value:
        if not isinstance(item, str) or len(item) > MAX_PHOTO_BYTES * 4 // 3 + 8:
            raise Problem(400, "photos")
        try:
            data = base64.b64decode(item, validate=True)
        except ValueError as err:
            raise Problem(400, "photos") from err
        if not data.startswith(b"\xff\xd8\xff") or len(data) > MAX_PHOTO_BYTES:
            raise Problem(400, "photos")  # the site sends JPEG only (it re-encodes every photo)
        out.append(data)
    return out


async def create_listing(bot: Bot, user: dict, body: dict) -> dict:
    profile = await db.get_web_seller(user["id"])
    if not profile:
        raise Problem(409, "profile")
    if profile.get("country") not in COUNTRIES:
        raise Problem(403, "country")
    since = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    active, recent = await db.web_listing_counts(user["id"], since)
    if active >= MAX_ACTIVE or recent >= MAX_PER_DAY:
        raise Problem(429, "limit")

    kind = _choice(body.get("type"), KINDS, "type")
    main_part = await _part(body.get("part"))
    main_text = None if main_part else _text(body.get("text"), 2, MAX_TEXT, "part")
    want_part = want_text = None
    if kind == "trade" and (body.get("want_part") or body.get("want_text")):
        want_part = await _part(body.get("want_part"))
        want_text = None if want_part else _text(body.get("want_text"), 2, MAX_TEXT, "want")
    price = body.get("price")
    if kind != "sell" or price in (None, ""):
        price = None
    elif not isinstance(price, int) or isinstance(price, bool) or not 0 <= price <= MAX_PRICE:
        raise Problem(400, "price")
    condition = body.get("condition")
    condition = None if kind == "wanted" or condition in (None, "") else _choice(condition, CONDITIONS, "condition")
    note = body.get("note")
    note = _text(note, 1, MAX_NOTE, "note") if isinstance(note, str) and note.strip() else None
    photos = _photos(body.get("photos"))

    urls = [await db.upload_photo(p) for p in photos]
    if not urls and main_part and main_part.get("image"):
        urls = [main_part["image"]]  # the maker's photo, like the bot's "catalog photo" button

    have = {"have_part_id": None, "have_text": None, "want_part_id": None, "want_text": None}
    if kind == "wanted":
        have.update(want_part_id=main_part["id"] if main_part else None, want_text=main_text)
    else:
        have.update(have_part_id=main_part["id"] if main_part else None, have_text=main_text,
                    want_part_id=want_part["id"] if want_part else None, want_text=want_text)
    row = {
        **have,
        "web_seller": user["id"],
        "team_id": None,
        "type": kind,
        "price_kzt": price,
        "condition": condition,
        "note": note,
        "city": profile["city"],
        "photos": urls,
    }
    if profile["country"] != "KZ":
        row["country"] = profile["country"]
    listing = await db.create_listing(row)
    full = {**listing, "country": profile["country"],
            "have_part": main_part if kind != "wanted" else None,
            "want_part": main_part if kind == "wanted" else want_part}
    await _announce(bot, full, profile)
    return {"listing": _listing_out(full)}


async def _announce(bot: Bot, full: dict, profile: dict) -> None:
    """Moderators, the community topic and part alerts, as for a listing from the bot."""
    seller = SimpleNamespace(full_name=f"{profile['name']} (website, {profile['contact_kind']}: {profile['contact']})",
                             username=None, id=None)
    try:
        from app.handlers.moderation import notify_new_listing
        await notify_new_listing(bot, full, seller)
    except Exception:
        logging.exception("could not tell admins about web listing %s", full["id"])
    try:
        from app.handlers.community import post_listing
        await post_listing(bot, full, None, None)
    except Exception:
        logging.exception("could not post web listing %s to the community", full["id"])
    try:
        from app.handlers.alerts import notify_alerts
        await notify_alerts(bot, full, None)
    except Exception:
        logging.exception("could not send alerts for web listing %s", full["id"])


async def close_listing(bot: Bot, user: dict, body: dict) -> dict:
    listing_id = body.get("id")
    if not isinstance(listing_id, int) or isinstance(listing_id, bool):
        raise Problem(400, "id")
    row = await db.close_web_listing(listing_id, user["id"])
    if not row:
        raise Problem(404, "gone")
    from app.handlers.community import remove_post
    await remove_post(bot, row)
    return {"closed": listing_id}


async def delete_account(bot: Bot, user: dict) -> dict:
    """Removes the seller, their listings (with uploaded photos) and their community posts."""
    from app.handlers.community import remove_post
    for listing_id in await db.web_listing_ids(user["id"]):
        row = await db.get_listing(listing_id)
        await remove_post(bot, row)
        await db.delete_listing(listing_id)
    await db.delete_web_seller(user["id"])
    return {"deleted": True}
