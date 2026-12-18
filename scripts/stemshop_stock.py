"""Saves today's STEMShop free stock into site/data/stemshop-stock.json.

The live stock comes from the bot's api/stock (the CRM, about hourly). The CRM
sometimes misses its time limit; the website and the bot then fall back to this
daily copy instead of showing no stock at all. Only part numbers and
quantities, the same as api/stock serves publicly.

Run from the repository root:  python3 scripts/stemshop_stock.py
"""

import json
import time
import urllib.request
from pathlib import Path

URL = "https://silkroad-bot.vercel.app/api/stock"
OUT = Path(__file__).resolve().parent.parent / "site" / "data" / "stemshop-stock.json"


def fetch() -> dict:
    last = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(URL, headers={"User-Agent": "AlmasuBot/1.0 (+https://almasu.app)"})
            with urllib.request.urlopen(req, timeout=60) as res:
                return json.load(res)
        except Exception as err:  # noqa: BLE001 - retried, then reported
            last = err
            time.sleep(20 * (attempt + 1))
    raise SystemExit(f"stock unavailable: {last}")


def main() -> None:
    data = fetch()
    items = sorted(
        ({"sku": i["sku"], "qty": i["qty"]} for i in data.get("items", [])
         if isinstance(i.get("sku"), str) and isinstance(i.get("qty"), int) and 0 < i["qty"] < 100000),
        key=lambda i: i["sku"])
    if len(items) < 50:
        raise SystemExit(f"only {len(items)} items: keeping the old file")
    OUT.write_text(json.dumps({"updated": data.get("updated"), "items": items}, separators=(",", ":")))
    print(f"wrote {len(items)} items to {OUT}")


if __name__ == "__main__":
    main()
