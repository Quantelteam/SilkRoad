"""Vercel serverless function: STEMShop's free stock as {sku: qty} for the website.

The CRM is read at most about once an hour: Vercel's CDN caches the answer
(s-maxage) and serves the last good one while it refreshes. Only part numbers
and quantities leave this function, never names, prices or anything else from
the CRM. CRM_LOGIN / CRM_PASSWORD live in the Vercel project's environment.
"""

import json
import logging
import os
import sys
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.shopstock import fetch_stock  # noqa: E402

ALLOWED_ORIGINS = {"https://almasu.app", "https://www.almasu.app"}


class handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        try:
            items = fetch_stock(os.environ["CRM_LOGIN"], os.environ["CRM_PASSWORD"])
            body = {
                "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "items": [{"sku": i["sku"], "qty": i["qty"]} for i in items if i["qty"] > 0],
            }
            status, cache = 200, "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400"
        except Exception:  # the site just hides the stock line
            logging.exception("STEMShop stock unavailable")
            body, status, cache = {"error": "stock unavailable"}, 502, "no-store"
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", cache)
        origin = self.headers.get("Origin", "")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Vary", "Origin")
        self.send_header("X-Bot-Build", "find-button")  # which deploy answered; checked after a push
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
