"""Vercel serverless function: points Telegram at api/telegram and sets the
command menu. Call it once after each deploy that changes the domain:

    curl -H "X-Setup-Secret: $WEBHOOK_SECRET" https://<bot domain>/api/setup

Add ?check to only read the webhook status. Telegram rate-limits setWebhook,
so use ?check for repeated checks. Add ?avatar to also set the bot's profile
photo to assets/avatar.jpg (Switch, Quattuor's mascot).
"""

import asyncio
import hmac
import json
import os
import sys
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import aiohttp  # noqa: E402

from app.bootstrap import make_bot, set_profile  # noqa: E402
from app.config import settings  # noqa: E402
from app.i18n import BRAND  # noqa: E402

SECRET = os.environ.get("WEBHOOK_SECRET", "")

# The bot's name is the brand in every language. The command menu, description
# and short description (profile and empty chat screen) are set in English,
# Russian and Kazakh by app.bootstrap.set_profile, texts in app/i18n.py.
BOT_NAME = BRAND
AVATAR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "avatar.jpg")


async def _set_avatar() -> dict:
    """setMyProfilePhoto, sent as multipart: the photo is a new upload each time."""
    form = aiohttp.FormData()
    form.add_field("photo", json.dumps({"type": "static", "photo": "attach://avatar"}))
    with open(AVATAR, "rb") as f:
        form.add_field("avatar", f.read(), filename="avatar.jpg", content_type="image/jpeg")
    url = f"https://api.telegram.org/bot{settings.bot_token}/setMyProfilePhoto"
    async with aiohttp.ClientSession() as http, http.post(url, data=form) as resp:
        body = await resp.json()
    return {"ok": body.get("ok"), "description": body.get("description")}


async def _setup(host: str, check_only: bool, avatar: bool = False) -> dict:
    bot = make_bot()
    try:
        if not check_only:
            await bot.set_webhook(
                url=f"https://{host}/api/telegram",
                secret_token=SECRET,
                allowed_updates=["message", "callback_query"],
            )
            await bot.set_my_name(BOT_NAME)
            await set_profile(bot)
        info = await bot.get_webhook_info()
        me = await bot.get_me()
        out = {"bot": me.username, "name": me.first_name, "webhook": info.url, "pending": info.pending_update_count,
               "last_error": info.last_error_message,
               # BotFather settings that decide whether the bot works in groups
               "can_join_groups": me.can_join_groups,
               "reads_all_group_messages": me.can_read_all_group_messages}
        if avatar:
            out["avatar"] = await _set_avatar()
        return out
    finally:
        await bot.session.close()


class handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        given = self.headers.get("X-Setup-Secret", "")
        if not SECRET or not hmac.compare_digest(given, SECRET):
            return self._reply(403, {"error": "forbidden"})
        host = self.headers.get("x-forwarded-host") or self.headers.get("Host", "")
        query = parse_qs(urlparse(self.path).query, keep_blank_values=True)
        try:
            self._reply(200, asyncio.run(_setup(host, "check" in query, "avatar" in query)))
        except Exception as exc:  # e.g. Telegram's "Too Many Requests" on setWebhook
            self._reply(502, {"error": type(exc).__name__, "detail": str(exc)[:300]})

    def _reply(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)
