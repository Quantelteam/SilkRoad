"""Contacts and reviews.

"Написать продавцу" buttons (website, community posts, alerts) open the bot
with /start c<listing id>. The bot notes who asked and hands over the seller's
Telegram. When the seller closes the listing, the bot asks who got the part;
that buyer then rates the deal 👍 or 👎, once. The totals show next to the
seller on the website and in the bot.
"""

import logging
from html import escape

from aiogram import Bot, F, Router
from aiogram.filters import CommandObject, CommandStart
from aiogram.fsm.context import FSMContext
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message

from app import db
from app.i18n import t
from app.keyboards import inline, site_link
from app.texts import format_listing, listing_title
from app.webseller import contact_url

router = Router()

MAX_BUYERS = 8


def _name(user) -> str:
    return f"@{user.username}" if user.username else (user.full_name or str(user.id))


@router.message(CommandStart(deep_link=True, magic=F.args.regexp(r"^c\d{1,12}$")))
async def contact_seller(message: Message, command: CommandObject, state: FSMContext, lang: str) -> None:
    await state.clear()
    listing_id = int(command.args[1:])
    listing = await db.get_listing(listing_id)
    if listing is None or listing.get("status") != "active":
        await message.answer(t("deal_listing_gone", lang))
        return
    if listing.get("web_seller"):
        await _web_contact(message, listing, lang)
        return
    seller = await db.get_user(listing["user_tg_id"])
    username = (seller or {}).get("username")
    if not username:
        await message.answer(t("deal_no_username", lang))
        return
    buyer = message.from_user
    rating = None
    try:  # the contact matters more than the bookkeeping
        if buyer.id != listing["user_tg_id"]:
            await db.add_contact(listing_id, buyer.id, _name(buyer))
        rating = await db.seller_rating(listing["user_tg_id"])
    except Exception:
        logging.exception("could not record contact for listing %s", listing_id)
    text = format_listing(listing, lang, team=(seller or {}).get("team"), username=username, rating=rating)
    rows = [[InlineKeyboardButton(text=t("btn_write_seller", lang, username=username),
                                  url=f"https://t.me/{username}")]]
    url = site_link(listing_id)
    if url:
        rows.append([InlineKeyboardButton(text=t("btn_on_website", lang), url=url)])
    await message.answer(f"{text}\n\n{t('deal_contact_hint', lang)}",
                         reply_markup=InlineKeyboardMarkup(inline_keyboard=rows))


async def _web_contact(message: Message, listing: dict, lang: str) -> None:
    """A listing posted on the website: its seller left a contact instead of a Telegram account."""
    seller = await db.get_web_seller(listing["web_seller"])
    if not seller:
        await message.answer(t("deal_listing_gone", lang))
        return
    kind, value = seller["contact_kind"], seller["contact"]
    line = t("deal_web_contact", lang, name=escape(seller["name"]), kind=t(f"contact_{kind}", lang),
             value=escape(value))
    rows = []
    url = contact_url(kind, value)
    if url:
        rows.append([InlineKeyboardButton(text=f"{t(f'contact_{kind}', lang)}: {value}", url=url)])
    site = site_link(listing["id"])
    if site:
        rows.append([InlineKeyboardButton(text=t("btn_on_website", lang), url=site)])
    await message.answer(f"{format_listing(listing, lang)}\n\n{line}",
                         reply_markup=InlineKeyboardMarkup(inline_keyboard=rows) if rows else None)


async def ask_who_bought(message: Message, listing: dict, seller_id: int, lang: str) -> None:
    """After a seller closes a listing: if people asked for the contact, which of them got it?"""
    try:
        contacts = [c for c in await db.listing_contacts(listing["id"]) if c["buyer_tg_id"] != seller_id]
    except Exception:
        logging.exception("could not load contacts of listing %s", listing["id"])
        return
    if not contacts:
        return
    rows = [[(c["buyer_name"] or str(c["buyer_tg_id"]), f"rv:to:{listing['id']}:{c['buyer_tg_id']}")]
            for c in contacts[-MAX_BUYERS:]]
    rows.append([(t("btn_deal_none", lang), "rv:none")])
    await message.answer(t("deal_who", lang), reply_markup=inline(rows))


@router.callback_query(F.data == "rv:none")
async def nobody(call: CallbackQuery, lang: str) -> None:
    await call.message.edit_text(t("deal_none", lang))
    await call.answer()


@router.callback_query(F.data.startswith("rv:to:"))
async def picked_buyer(call: CallbackQuery, bot: Bot, lang: str) -> None:
    _, _, raw_listing, raw_buyer = call.data.split(":")
    listing_id, buyer_id = int(raw_listing), int(raw_buyer)
    listing = await db.get_listing(listing_id, call.from_user.id)
    contacts = await db.listing_contacts(listing_id) if listing else []
    contact = next((c for c in contacts if c["buyer_tg_id"] == buyer_id), None)
    if listing is None or contact is None:
        await call.answer(t("not_yours", lang), show_alert=True)
        return
    review = await db.create_review(listing_id, call.from_user.id, buyer_id)
    if review is None:
        await call.answer(t("deal_already_asked", lang), show_alert=True)
        return
    buyer_lang = (await db.get_langs([buyer_id])).get(buyer_id, lang)
    seller = f"@{call.from_user.username}" if call.from_user.username else call.from_user.full_name
    kb = inline([[(t("btn_vote_up", buyer_lang), f"rv:up:{review['id']}"),
                  (t("btn_vote_down", buyer_lang), f"rv:dn:{review['id']}")]])
    try:
        await bot.send_message(buyer_id, t("deal_rate", buyer_lang, seller=escape(seller),
                                           part=escape(listing_title(listing)), id=listing_id),
                               reply_markup=kb)
    except Exception:
        logging.info("could not ask buyer %s for a review", buyer_id)
        await call.message.edit_text(t("deal_buyer_unreachable", lang, buyer=escape(contact["buyer_name"] or "")))
        await call.answer()
        return
    await call.message.edit_text(t("deal_asked", lang, buyer=escape(contact["buyer_name"] or "")))
    await call.answer()


@router.callback_query(F.data.startswith("rv:up:") | F.data.startswith("rv:dn:"))
async def vote(call: CallbackQuery, bot: Bot, lang: str) -> None:
    _, kind, raw_id = call.data.split(":")
    review = await db.cast_vote(int(raw_id), call.from_user.id, 1 if kind == "up" else -1)
    if review is None:
        await call.answer(t("deal_already_voted", lang), show_alert=True)
        return
    await call.message.edit_text(t("deal_thanks", lang))
    await call.answer()
    seller_id = review["seller_tg_id"]
    seller_lang = (await db.get_langs([seller_id])).get(seller_id, "ru")
    try:
        await bot.send_message(seller_id, t("deal_voted_up" if kind == "up" else "deal_voted_down", seller_lang,
                                            id=review.get("listing_id") or "-"))
    except Exception:
        logging.info("could not tell seller %s about a review", seller_id)
