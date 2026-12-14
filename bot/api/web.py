"""Vercel serverless function: posting from the website.

POST JSON {"action": ..., ...} with the seller's Supabase access token in
Authorization: Bearer. Actions: me, profile, create, close, delete_account.
Only https://almasu.app may call it from a browser (CORS). See app/webseller.py.
"""

import asyncio
import json
import logging
import os
import sys
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import webseller  # noqa: E402
from app.bootstrap import make_bot  # noqa: E402

ALLOWED_ORIGINS = {"https://almasu.app", "https://www.almasu.app"}
MAX_BODY = 4_000_000  # three photos the site shrank to about 200 KB each, with room to spare


async def _run(action: str, token: str, body: dict) -> dict:
    user = await asyncio.to_thread(webseller.verify_token, token)
    if action == "me":
        return await webseller.me(user)
    if action == "profile":
        return await webseller.save_profile(user, body)
    if action not in ("create", "close", "delete_account"):
        raise webseller.Problem(400, "action")
    bot = make_bot()
    try:
        if action == "create":
            return await webseller.create_listing(bot, user, body)
        if action == "close":
            return await webseller.close_listing(bot, user, body)
        return await webseller.delete_account(bot, user)
    finally:
        await bot.session.close()


class handler(BaseHTTPRequestHandler):
    def do_OPTIONS(self) -> None:
        self._reply(204, None)

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self._reply(413 if length > MAX_BODY else 400, {"error": "size"})
        try:
            body = json.loads(self.rfile.read(length))
        except ValueError:
            return self._reply(400, {"error": "json"})
        if not isinstance(body, dict) or not isinstance(body.get("action"), str):
            return self._reply(400, {"error": "action"})
        auth = self.headers.get("Authorization", "")
        token = auth[7:] if auth.startswith("Bearer ") else ""
        try:
            result = asyncio.run(_run(body["action"], token, body))
        except webseller.Problem as problem:
            return self._reply(problem.status, {"error": problem.code})
        except Exception:
            logging.exception("web action %s failed", body.get("action"))
            return self._reply(500, {"error": "server"})
        self._reply(200, result)

    def _reply(self, status: int, body: dict | None) -> None:
        self.send_response(status)
        origin = self.headers.get("Origin", "")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Cache-Control", "no-store")
        if body is None:
            self.end_headers()
            return
        data = json.dumps(body).encode()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
