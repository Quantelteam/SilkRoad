"""One Almasu for Kazakhstan and Thailand (supabase/countries.sql).

A team's country comes from the team list; a solo seller picks theirs. A
listing takes its seller's country, and its price is in that country's
currency (the column is still called price_kzt).
"""

DEFAULT = "KZ"
CURRENCY = {"KZ": "₸", "TH": "฿"}
# Thai teams get the bot in English until there is a Thai translation.
LANG = {"TH": "en"}


def user_country(user: dict | None) -> str:
    team = (user or {}).get("team") or {}
    country = team.get("country") or (user or {}).get("country")
    return country if country in CURRENCY else DEFAULT


def listing_country(listing: dict | None) -> str:
    country = (listing or {}).get("country")
    return country if country in CURRENCY else DEFAULT
