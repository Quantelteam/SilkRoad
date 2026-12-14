"""People write what they need, the bot finds it.

In a private chat any plain message outside a flow is a search. In a group:
/find, a message that mentions the bot, or one that starts like a request
("ищу ...", "нужен ...", "у кого есть ..."). For those the bot answers only when
it found something, so ordinary chat stays quiet. Messages are not stored.
"""

import re
from html import escape
from urllib.parse import quote

from aiogram import Bot, F, Router
from aiogram.filters import Command, CommandObject
from aiogram.fsm.context import FSMContext
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message

from app import db, search
from app.config import ALERTS_ENABLED
from app.country import DEFAULT, listing_country, user_country
from app.i18n import t
from app.keyboards import contact_link
from app.texts import listing_title, part_label, price_label, type_label

router = Router()

SHOP_SEARCH = "https://www.stemshop.kz/search?q="
MAX_QUERY = 80
REQUEST_START = re.compile(
    r"^\s*(ищу|ищем|нужен|нужна|нужны|нужно|надо|куплю|у\s+кого\s+(есть|нибудь)|кто\s+(продаст|отдаст)|"
    r"есть\s+у\s+кого|керек|іздеймін|кімде|wtb|looking\s+for|need|anyone\s+(has|have))\b",
    re.IGNORECASE)


def is_request(text: str) -> bool:
    return bool(REQUEST_START.match(text or ""))


def _line(listing: dict, lang: str) -> str:
    kind = listing["type"]
    what = price_label(listing.get("price_kzt"), lang, listing_country(listing)) if kind == "sell" else type_label(kind, lang)
    seller = listing.get("seller") or {}
    team = seller.get("team")
    where = listing.get("city") or (team or {}).get("city") or ""
    who = f"{team['program']} #{team['number']}" if team else ""
    tail = " · ".join(x for x in (escape(where), who) if x)
    return f"• <b>{escape(listing_title(listing))}</b> — {what}" + (f" · {tail}" if tail else "")


async def answer(message: Message, bot: Bot, text: str, lang: str, *, quiet: bool,
                 state: FSMContext | None = None, country: str = DEFAULT) -> bool:
    """Searches one country's listings and replies. With quiet=True nothing is sent when nothing is found."""
    query = (text or "").strip()[:MAX_QUERY]
    groups, listings, shop = await search.find(query, country)
    if not groups:
        if not quiet:
            await message.reply(t("find_usage", lang))
        return False
    if not listings and not shop and quiet:
        return False

    me = await bot.me()
    lines, rows = [], []
    if listings:
        lines.append(t("find_results", lang, query=escape(query)))
        lines += [_line(l, lang) for l in listings]
        rows += [[InlineKeyboardButton(text=f"✉️ #{l['id']} {listing_title(l)[:28]}",
                                       url=contact_link(me.username, l["id"]))] for l in listings]
    else:
        lines.append(t("find_none", lang, query=escape(query)))
    if shop:
        lines.append("")
        lines.append(t("find_shop", lang))
        lines += [f"• {escape(part_label(p))} — {t('find_qty', lang, n=qty)}" for p, qty in shop]
        rows += [[InlineKeyboardButton(text=f"🛒 {part_label(p)[:32]}", url=SHOP_SEARCH + quote(p["sku"]))]
                 for p, _ in shop]
    if state is not None and ALERTS_ENABLED and not listings:
        await state.update_data(find_query=query)
        rows.append([InlineKeyboardButton(text=t("btn_find_alert", lang), callback_data="fd:alert")])
    await message.reply("\n".join(lines), reply_markup=InlineKeyboardMarkup(inline_keyboard=rows) if rows else None,
                        disable_web_page_preview=True)
    return True


@router.message(Command("find"))
async def find_command(message: Message, command: CommandObject, bot: Bot, state: FSMContext,
                       user: dict | None, lang: str) -> None:
    await state.clear()
    await answer(message, bot, command.args or "", lang, quiet=False, state=state, country=user_country(user))


@router.callback_query(F.data == "fd:alert")
async def alert_from_search(call: CallbackQuery, state: FSMContext, lang: str) -> None:
    query = (await state.get_data()).get("find_query")
    if not query:
        await call.answer(t("stale_step", lang), show_alert=True)
        return
    if len(await db.user_alerts(call.from_user.id)) >= db.MAX_ALERTS:
        await call.answer(t("alerts_full", lang, max=db.MAX_ALERTS), show_alert=True)
        return
    added = await db.add_alert(call.from_user.id, query=query)
    await call.answer()
    await call.message.edit_reply_markup(reply_markup=None)
    await call.message.answer(t("alert_added" if added else "alert_exists", lang, part=escape(query)))
