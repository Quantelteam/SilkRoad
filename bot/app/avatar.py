"""The bot's profile photo (assets/avatar.jpg: Switch, Quattuor's mascot).

api/setup?avatar sets it on demand. The webhook also calls ensure_avatar after
an update: when the photo in assets is newer than the one recorded in
bot_settings, the bot sets it once by itself, so a new avatar goes live with
the deploy without anyone calling api/setup."""

import json
import logging
import os

import aiohttp

from app import db
from app.config import settings

AVATAR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "avatar.jpg")
# Bump when assets/avatar.jpg changes.
AVATAR_VERSION = "switch-1"
SETTING = "avatar_version"

_checked = False  # once per warm process


async def set_avatar() -> dict:
    """setMyProfilePhoto, sent as multipart: the photo is a new upload each time."""
    form = aiohttp.FormData()
    form.add_field("photo", json.dumps({"type": "static", "photo": "attach://avatar"}))
    with open(AVATAR, "rb") as f:
        form.add_field("avatar", f.read(), filename="avatar.jpg", content_type="image/jpeg")
    url = f"https://api.telegram.org/bot{settings.bot_token}/setMyProfilePhoto"
    timeout = aiohttp.ClientTimeout(total=10)
    async with aiohttp.ClientSession(timeout=timeout) as http, http.post(url, data=form) as resp:
        body = await resp.json()
    return {"ok": body.get("ok"), "description": body.get("description")}


async def ensure_avatar() -> None:
    """Sets the avatar if this version hasn't been set yet. Never raises."""
    global _checked
    if _checked:
        return
    _checked = True
    try:
        if await db.get_setting(SETTING) == AVATAR_VERSION:
            return
        result = await set_avatar()
        if result.get("ok"):
            await db.set_setting(SETTING, AVATAR_VERSION)
            logging.info("avatar set to %s", AVATAR_VERSION)
        else:
            logging.warning("avatar not set: %s", result.get("description"))
    except Exception:  # noqa: BLE001 - the avatar must never break an update
        logging.warning("avatar check failed", exc_info=True)
