"""Thin async wrapper around Supabase. The bot writes, the website reads."""

import asyncio
import logging
import re
import uuid
from datetime import datetime, timezone

from supabase import create_client

from app.config import PHOTO_BUCKET, settings

_client = create_client(settings.supabase_url, settings.supabase_service_key)

# PostgREST `or` filters are comma/parenthesis separated, so those characters
# cannot be part of a search term.
_UNSAFE = re.compile(r"[,()%*\\]")


# --- teams and users -------------------------------------------------------

async def find_team(program: str, number: int) -> dict | None:
    def run():
        res = (_client.table("teams").select("*")
               .eq("program", program).eq("number", number).limit(1).execute())
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def create_approved_team(program: str, number: int, name: str, city: str) -> dict:
    """A team a moderator approved. If it exists by now, return that one."""
    def run():
        res = (_client.table("teams")
               .upsert({"program": program, "number": number, "name": name, "city": city,
                        "source": "request"},
                       on_conflict="program,number", ignore_duplicates=True)
               .execute())
        if res.data:
            return res.data[0]
        found = (_client.table("teams").select("*")
                 .eq("program", program).eq("number", number).limit(1).execute())
        return found.data[0]

    return await asyncio.to_thread(run)


# --- team requests (teams that are not on the USTEM Connect list) ----------

async def pending_request_for_user(tg_id: int) -> dict | None:
    def run():
        res = (_client.table("team_requests").select("*")
               .eq("tg_id", tg_id).eq("status", "pending").limit(1).execute())
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def pending_request_for_team(program: str, number: int) -> dict | None:
    def run():
        res = (_client.table("team_requests").select("*")
               .eq("program", program).eq("number", number).eq("status", "pending")
               .limit(1).execute())
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def create_team_request(data: dict) -> dict | None:
    """Stores a request. None if this user or this team already has one open."""
    def run():
        try:
            res = _client.table("team_requests").insert(data).execute()
        except Exception as exc:  # unique index: an open request already exists
            if "duplicate key" in str(exc) or "23505" in str(exc):
                return None
            raise
        return res.data[0]

    return await asyncio.to_thread(run)


async def decide_team_request(request_id: int, status: str, reviewer_id: int) -> dict | None:
    """Approves or rejects a pending request. The update only matches while the
    request is still pending, so if two moderators press at once only one wins;
    the other gets None."""
    def run():
        res = (_client.table("team_requests")
               .update({"status": status, "reviewed_by": reviewer_id,
                        "reviewed_at": datetime.now(timezone.utc).isoformat()})
               .eq("id", request_id).eq("status", "pending")
               .execute())
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def get_team_request(request_id: int) -> dict | None:
    def run():
        res = _client.table("team_requests").select("*").eq("id", request_id).limit(1).execute()
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def set_team_checked(team_id: int, checked: bool, by: int) -> dict | None:
    """Puts the ✓ on a team, or takes it off. Returns the team, or None if it doesn't exist."""
    fields = {"checked_at": datetime.now(timezone.utc).isoformat(), "checked_by": by} if checked \
        else {"checked_at": None, "checked_by": None}

    def run():
        res = _client.table("teams").update(fields).eq("id", team_id).execute()
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def get_team(team_id: int) -> dict | None:
    def run():
        res = _client.table("teams").select("*").eq("id", team_id).limit(1).execute()
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def moderator_ids() -> set[int]:
    """ADMIN_IDS from the config plus users marked admin in the database."""
    def run():
        res = _client.table("users").select("tg_id").eq("role", "admin").execute()
        return {row["tg_id"] for row in res.data}

    return set(settings.admin_ids) | await asyncio.to_thread(run)


async def get_user(tg_id: int) -> dict | None:
    def run():
        res = (_client.table("users").select("*, team:teams(*)")
               .eq("tg_id", tg_id).limit(1).execute())
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def save_user(tg_id: int, username: str | None, full_name: str, team_id: int) -> dict:
    def run():
        res = (_client.table("users")
               .upsert({"tg_id": tg_id, "username": username,
                        "full_name": full_name, "team_id": team_id})
               .execute())
        return res.data[0]

    return await asyncio.to_thread(run)


async def user_countries(tg_ids: list[int]) -> dict[int, str]:
    """Each user's country: their team's, or their own as a solo seller. Users the
    bot doesn't know are left out."""
    if not tg_ids:
        return {}

    def run():
        res = (_client.table("users").select("*, team:teams(*)")
               .in_("tg_id", tg_ids).execute())
        return res.data or []

    from app.country import user_country
    return {row["tg_id"]: user_country(row) for row in await asyncio.to_thread(run)}


async def save_solo_user(tg_id: int, username: str | None, full_name: str, program: str, city: str,
                         country: str = "KZ") -> dict:
    """A seller on their own: no team, so no ✓, but they post right away."""
    row = {"tg_id": tg_id, "username": username, "full_name": full_name,
           "team_id": None, "program": program, "city": city}
    if country != "KZ":  # Kazakhstan is the default (and works before supabase/countries.sql)
        row["country"] = country

    def run():
        res = _client.table("users").upsert(row).execute()
        return res.data[0]

    return await asyncio.to_thread(run)


async def attach_listings_to_team(tg_id: int, team_id: int) -> None:
    """A solo seller joined a team: their active listings now show the team."""
    def run():
        (_client.table("listings").update({"team_id": team_id})
         .eq("user_tg_id", tg_id).is_("team_id", "null").eq("status", "active").execute())

    await asyncio.to_thread(run)


async def leave_team(tg_id: int) -> int:
    """Closes the user's active listings and takes them off their team. Returns how
    many listings were closed. The user row stays, so their history keeps its owner."""
    now = datetime.now(timezone.utc).isoformat()

    def run():
        closed = (_client.table("listings").update({"status": "closed", "updated_at": now})
                  .eq("user_tg_id", tg_id).eq("status", "active").execute())
        _client.table("users").update({"team_id": None}).eq("tg_id", tg_id).execute()
        return len(closed.data or [])

    return await asyncio.to_thread(run)


async def update_username(tg_id: int, username: str | None) -> None:
    def run():
        _client.table("users").update({"username": username}).eq("tg_id", tg_id).execute()

    await asyncio.to_thread(run)


# --- language preference (table user_prefs, see supabase/user_prefs.sql) ----
# Kept apart from `users`: those rows only exist after team registration and
# are deleted when data is wiped, but the language is chosen before that.

async def get_lang(tg_id: int) -> str | None:
    """The language this user picked, or None if they never picked one."""
    def run():
        res = _client.table("user_prefs").select("lang").eq("tg_id", tg_id).limit(1).execute()
        return res.data[0]["lang"] if res.data else None

    return await asyncio.to_thread(run)


async def get_langs(tg_ids: list[int]) -> dict[int, str]:
    """Picked languages for several users at once (for messages to moderators)."""
    ids = list(tg_ids)
    if not ids:
        return {}

    def run():
        res = _client.table("user_prefs").select("tg_id, lang").in_("tg_id", ids).execute()
        return {row["tg_id"]: row["lang"] for row in res.data}

    return await asyncio.to_thread(run)


async def set_lang(tg_id: int, lang: str) -> None:
    now = datetime.now(timezone.utc).isoformat()

    def run():
        _client.table("user_prefs").upsert({"tg_id": tg_id, "lang": lang, "updated_at": now}).execute()

    await asyncio.to_thread(run)


# --- parts catalog ---------------------------------------------------------

async def search_parts(query: str, program: str = "FTC", limit: int = 10) -> list[dict]:
    """Catalog parts for one program: FTC parts for FTC teams, LEGO for FLL."""
    term = _UNSAFE.sub(" ", query).strip()
    if not term:
        return []

    def run():
        res = (_client.table("parts").select("*").eq("program", program)
               .or_(f"name.ilike.%{term}%,sku.ilike.%{term}%,brand.ilike.%{term}%")
               .order("name").limit(limit).execute())
        return res.data

    return await asyncio.to_thread(run)


async def list_categories(program: str = "FTC") -> list[str]:
    def run():
        res = _client.table("parts").select("category").eq("program", program).execute()
        return sorted({row["category"] for row in res.data})

    return await asyncio.to_thread(run)


async def parts_in_category(category: str, program: str = "FTC", limit: int = 60) -> list[dict]:
    def run():
        res = (_client.table("parts").select("*").eq("program", program)
               .eq("category", category).order("name").limit(limit).execute())
        return res.data

    return await asyncio.to_thread(run)


async def find_part_by_sku(sku: str) -> dict | None:
    def run():
        res = _client.table("parts").select("*").eq("sku", sku).order("id").limit(1).execute()
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def get_part(part_id: int) -> dict | None:
    def run():
        res = _client.table("parts").select("*").eq("id", part_id).limit(1).execute()
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


# --- listings --------------------------------------------------------------

_LISTING_SELECT = "*, have_part:parts!listings_have_part_id_fkey(*), want_part:parts!listings_want_part_id_fkey(*)"


async def create_listing(data: dict) -> dict:
    def run():
        res = _client.table("listings").insert(data).execute()
        return res.data[0]

    return await asyncio.to_thread(run)


async def user_listings(tg_id: int, status: str = "active") -> list[dict]:
    def run():
        res = (_client.table("listings").select(_LISTING_SELECT)
               .eq("user_tg_id", tg_id).eq("status", status)
               .order("created_at", desc=True).execute())
        return res.data

    return await asyncio.to_thread(run)


async def get_listing(listing_id: int, tg_id: int | None = None) -> dict | None:
    def run():
        query = _client.table("listings").select(_LISTING_SELECT).eq("id", listing_id)
        if tg_id is not None:
            query = query.eq("user_tg_id", tg_id)
        res = query.limit(1).execute()
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def update_listing(listing_id: int, tg_id: int, fields: dict) -> dict | None:
    now = datetime.now(timezone.utc).isoformat()

    def run():
        res = (_client.table("listings").update({**fields, "updated_at": now})
               .eq("id", listing_id).eq("user_tg_id", tg_id).execute())
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def active_offers(limit: int = 1000) -> list[dict]:
    """Every active listing that offers a part (sell, trade, give), newest first, with its seller."""
    def run():
        res = (_client.table("listings").select(_LISTING_SELECT + ", seller:users(username, team:teams(*))")
               .eq("status", "active").neq("type", "wanted")
               .order("created_at", desc=True).limit(limit).execute())
        return res.data or []

    return await asyncio.to_thread(run)


async def all_parts() -> list[dict]:
    def run():
        res = _client.table("parts").select("id, name, brand, sku, category, program").execute()
        return res.data or []

    return await asyncio.to_thread(run)


async def recent_listings(limit: int = 10) -> list[dict]:
    """The newest active listings of every team, for admins."""
    def run():
        res = (_client.table("listings").select(_LISTING_SELECT)
               .eq("status", "active").order("created_at", desc=True).limit(limit).execute())
        return res.data

    return await asyncio.to_thread(run)


async def delete_listing(listing_id: int) -> dict | None:
    """Admins only: removes a listing for good, with the photos it uploaded.
    Catalog photos (the makers' own, on other sites) are left alone."""
    marker = f"/object/public/{PHOTO_BUCKET}/"

    def run():
        res = _client.table("listings").delete().eq("id", listing_id).execute()
        if not res.data:
            return None
        row = res.data[0]
        ours = [url.split(marker, 1)[1].split("?", 1)[0] for url in (row.get("photos") or []) if marker in url]
        if ours:
            try:
                _client.storage.from_(PHOTO_BUCKET).remove(ours)
            except Exception:  # the listing is gone either way; a stray file is harmless
                logging.warning("could not remove photos of listing %s", listing_id)
        return row

    return await asyncio.to_thread(run)


async def user_listing_rows(tg_id: int) -> list[dict]:
    """Every listing of a user, active or closed, with its community post."""
    def run():
        res = (_client.table("listings").select("id, community_post")
               .eq("user_tg_id", tg_id).execute())
        return res.data or []

    return await asyncio.to_thread(run)


async def forget_user(tg_id: int) -> None:
    """/forget: removes what is left about a user once their listings are deleted:
    the profile, the language choice, any team request, part alerts, contacts
    asked for and reviews given or received. Teams stay: they
    belong to the team, not to one member."""
    def run():
        _client.table("team_requests").delete().eq("tg_id", tg_id).execute()
        _client.table("part_alerts").delete().eq("tg_id", tg_id).execute()
        _client.table("listing_contacts").delete().eq("buyer_tg_id", tg_id).execute()
        _client.table("reviews").delete().or_(f"seller_tg_id.eq.{tg_id},buyer_tg_id.eq.{tg_id}").execute()
        _client.table("users").delete().eq("tg_id", tg_id).execute()
        _client.table("user_prefs").delete().eq("tg_id", tg_id).execute()

    await asyncio.to_thread(run)


async def get_setting(key: str):
    def run():
        res = _client.table("bot_settings").select("value").eq("key", key).limit(1).execute()
        return res.data[0]["value"] if res.data else None

    return await asyncio.to_thread(run)


async def set_setting(key: str, value) -> None:
    now = datetime.now(timezone.utc).isoformat()

    def run():
        if value is None:
            _client.table("bot_settings").delete().eq("key", key).execute()
        else:
            _client.table("bot_settings").upsert({"key": key, "value": value, "updated_at": now}).execute()

    await asyncio.to_thread(run)


async def set_community_post(listing_id: int, post: dict | None) -> None:
    def run():
        _client.table("listings").update({"community_post": post}).eq("id", listing_id).execute()

    await asyncio.to_thread(run)


# --- part alerts (supabase/alerts_reviews.sql) ------------------------------

MAX_ALERTS = 20


def _duplicate(exc: Exception) -> bool:
    return "duplicate key" in str(exc) or "23505" in str(exc)


async def user_alerts(tg_id: int) -> list[dict]:
    def run():
        res = (_client.table("part_alerts").select("id, query, part:parts(*)")
               .eq("tg_id", tg_id).order("created_at").execute())
        return res.data or []

    return await asyncio.to_thread(run)


async def add_alert(tg_id: int, part_id: int | None = None, query: str | None = None) -> dict | None:
    """None if the user already waits for this part."""
    def run():
        try:
            res = _client.table("part_alerts").insert(
                {"tg_id": tg_id, "part_id": part_id, "query": query}).execute()
        except Exception as exc:
            if _duplicate(exc):
                return None
            raise
        return res.data[0]

    return await asyncio.to_thread(run)


async def delete_alert(alert_id: int, tg_id: int) -> bool:
    def run():
        res = _client.table("part_alerts").delete().eq("id", alert_id).eq("tg_id", tg_id).execute()
        return bool(res.data)

    return await asyncio.to_thread(run)


def _words(text: str) -> list[str]:
    return re.findall(r"\w+", text.lower())


async def alert_recipients(part_id: int | None, label: str) -> set[int]:
    """Who waits for a part that was just put up: alerts on that catalog part,
    open "wanted" listings for it, and word alerts whose every word is in its name."""
    haystack = " ".join(_words(label))

    def run():
        ids: set[int] = set()
        if part_id is not None:
            res = _client.table("part_alerts").select("tg_id").eq("part_id", part_id).execute()
            ids |= {row["tg_id"] for row in res.data}
            res = (_client.table("listings").select("user_tg_id").eq("type", "wanted")
                   .eq("status", "active").eq("want_part_id", part_id).execute())
            ids |= {row["user_tg_id"] for row in res.data}
        res = (_client.table("part_alerts").select("tg_id, query")
               .not_.is_("query", "null").limit(5000).execute())
        for row in res.data:
            words = _words(row["query"])
            if words and all(w in haystack for w in words):
                ids.add(row["tg_id"])
        return ids

    return await asyncio.to_thread(run)


# --- contacts and reviews (supabase/alerts_reviews.sql) --------------------

async def add_contact(listing_id: int, buyer_tg_id: int, buyer_name: str) -> None:
    def run():
        (_client.table("listing_contacts")
         .upsert({"listing_id": listing_id, "buyer_tg_id": buyer_tg_id, "buyer_name": buyer_name},
                 on_conflict="listing_id,buyer_tg_id", ignore_duplicates=True)
         .execute())

    await asyncio.to_thread(run)


async def listing_contacts(listing_id: int) -> list[dict]:
    def run():
        res = (_client.table("listing_contacts").select("buyer_tg_id, buyer_name")
               .eq("listing_id", listing_id).order("created_at").execute())
        return res.data or []

    return await asyncio.to_thread(run)


async def create_review(listing_id: int, seller_tg_id: int, buyer_tg_id: int) -> dict | None:
    """Opens a review the buyer can vote on. None if this buyer was already asked."""
    def run():
        try:
            res = _client.table("reviews").insert({"listing_id": listing_id, "seller_tg_id": seller_tg_id,
                                                   "buyer_tg_id": buyer_tg_id}).execute()
        except Exception as exc:
            if _duplicate(exc):
                return None
            raise
        return res.data[0]

    return await asyncio.to_thread(run)


async def cast_vote(review_id: int, buyer_tg_id: int, vote: int) -> dict | None:
    """Only the asked buyer, only once: the update matches while the vote is empty."""
    now = datetime.now(timezone.utc).isoformat()

    def run():
        res = (_client.table("reviews").update({"vote": vote, "voted_at": now})
               .eq("id", review_id).eq("buyer_tg_id", buyer_tg_id).is_("vote", "null").execute())
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def seller_rating(tg_id: int) -> tuple[int, int]:
    def run():
        res = (_client.table("reviews").select("vote").eq("seller_tg_id", tg_id)
               .not_.is_("vote", "null").execute())
        votes = [row["vote"] for row in res.data]
        return votes.count(1), votes.count(-1)

    return await asyncio.to_thread(run)


# --- photos ----------------------------------------------------------------

async def upload_photo(image: bytes) -> str:
    path = f"{uuid.uuid4().hex}.jpg"

    def run():
        storage = _client.storage.from_(PHOTO_BUCKET)
        storage.upload(path, image, {"content-type": "image/jpeg"})
        return storage.get_public_url(path)

    return await asyncio.to_thread(run)


# --- website sellers (supabase/web_sellers.sql) -----------------------------

async def get_web_seller(auth_id: str) -> dict | None:
    def run():
        res = _client.table("web_sellers").select("*").eq("auth_id", auth_id).limit(1).execute()
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def save_web_seller(row: dict) -> dict:
    row = {**row, "updated_at": datetime.now(timezone.utc).isoformat()}

    def run():
        return _client.table("web_sellers").upsert(row).execute().data[0]

    return await asyncio.to_thread(run)


async def web_listings(auth_id: str) -> list[dict]:
    def run():
        res = (_client.table("listings").select(_LISTING_SELECT)
               .eq("web_seller", auth_id).eq("status", "active")
               .order("created_at", desc=True).execute())
        return res.data or []

    return await asyncio.to_thread(run)


async def web_listing_counts(auth_id: str, since: str) -> tuple[int, int]:
    """(active listings, listings created since `since`) of one website seller."""
    def run():
        active = (_client.table("listings").select("id", count="exact")
                  .eq("web_seller", auth_id).eq("status", "active").execute())
        recent = (_client.table("listings").select("id", count="exact")
                  .eq("web_seller", auth_id).gte("created_at", since).execute())
        return active.count or 0, recent.count or 0

    return await asyncio.to_thread(run)


async def close_web_listing(listing_id: int, auth_id: str) -> dict | None:
    def run():
        res = (_client.table("listings")
               .update({"status": "closed", "updated_at": datetime.now(timezone.utc).isoformat()})
               .eq("id", listing_id).eq("web_seller", auth_id).eq("status", "active").execute())
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)


async def web_listing_ids(auth_id: str) -> list[int]:
    def run():
        res = _client.table("listings").select("id").eq("web_seller", auth_id).execute()
        return [row["id"] for row in res.data or []]

    return await asyncio.to_thread(run)


async def delete_web_seller(auth_id: str) -> None:
    def run():
        _client.table("web_sellers").delete().eq("auth_id", auth_id).execute()

    await asyncio.to_thread(run)


async def find_part_by_name(name: str, brand: str | None) -> dict | None:
    def run():
        query = _client.table("parts").select("*").eq("name", name)
        query = query.eq("brand", brand) if brand else query.is_("brand", "null")
        res = query.order("id").limit(1).execute()
        return res.data[0] if res.data else None

    return await asyncio.to_thread(run)
