"""STEMShop's free stock, read from their CRM with the read-only partner account
they gave Almasu (role "free stock only"). Standard library only, so the
api/stock function needs nothing else. The CRM has no JSON API: it logs in
through its own login form and reads the server-rendered stock table."""
import html
import http.cookiejar
import re
import urllib.request
import uuid

BASE = "https://crm.stemshop.kz"
UA = "AlmasuBot/1.0 (+https://almasu.app)"

def _opener():
    jar = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    op.addheaders = [("User-Agent", UA)]
    return op, jar

def _multipart(fields):
    b = uuid.uuid4().hex
    body = b"".join(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode() for k, v in fields)
    return body + f"--{b}--\r\n".encode(), f"multipart/form-data; boundary={b}"

def login(op, user, password):
    page = op.open(f"{BASE}/login", timeout=20).read().decode("utf-8", "ignore")
    fields = [(html.unescape(n), html.unescape(v)) for n, v in
              re.findall(r'<input type="hidden" name="([^"]+)"(?: value="([^"]*)")?', page)]
    fields += [("login", user), ("password", password)]
    body, ctype = _multipart(fields)
    req = urllib.request.Request(f"{BASE}/login", data=body, headers={"Content-Type": ctype})
    op.open(req, timeout=20).read()

def parse_stock(page):
    """Rows of the stock table: name, SKU, brand, free quantity."""
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", "", page, flags=re.S)
    text = re.sub(r"<[^>]+>", "\n", text)
    lines = [html.unescape(l).strip() for l in text.split("\n")]
    lines = [l for l in lines if l]
    items = []
    for i, l in enumerate(lines):
        if l == "·" and 2 <= i and i + 2 < len(lines) and lines[i + 2].isdigit():
            items.append({"sku": lines[i - 1], "name": lines[i - 2], "brand": lines[i + 1], "qty": int(lines[i + 2])})
    return items

def fetch_stock(user, password, max_pages=30):
    op, jar = _opener()
    login(op, user, password)
    if not any(c.name == "sid" for c in jar):
        raise RuntimeError("CRM login failed")
    items, page = [], 1
    while page <= max_pages:
        html_ = op.open(f"{BASE}/stock?page={page}", timeout=20).read().decode("utf-8", "ignore")
        got = parse_stock(html_)
        items += got
        if f'href="/stock?page={page + 1}"' not in html_ or not got:
            break
        page += 1
    return items
