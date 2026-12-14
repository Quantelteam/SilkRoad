"""Almasu in a community group with topics (FIRST Central Asia Community).

Every new listing goes into one topic, with buttons to message the seller and
to the website. Closing or removing a listing deletes its post. An admin picks
the topic by sending /here in it, and /nothere stops the posts. Members can ask
for a part (/find, a mention, or "ищу ..."), and the bot answers with matching
listings (see handlers/finder.py). "Продаю ..." gets a listing preview with a
Publish button for its author (handlers/quick.py). Other messages are ignored
and not stored.
"""

import logging
import re
from html import escape

from aiogram import Bot, F, Router
from aiogram.filters import Command, CommandObject
from aiogram.fsm.context import FSMContext
from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup, Message

from app.country import DEFAULT, listing_country
from app import db
from app.i18n import t
from app.keyboards import contact_link, site_link
from app.texts import format_listing

router = Router()
router.message.filter(F.chat.type.in_({"group", "supergroup"}))

SETTING = "community"


def _bot_link(username: str) -> str:
    return f"https://t.me/{username}"


def _post_kb(listing_id: int, bot_username: str, lang: str) -> InlineKeyboardMarkup:
    row = [InlineKeyboardButton(text=t("btn_contact_seller", lang), url=contact_link(bot_username, listing_id))]
    url = site_link(listing_id)
    if url:
        row.append(InlineKeyboardButton(text=t("community_btn_site", lang), url=url))
    second = [InlineKeyboardButton(text=t("community_btn_bot", lang), url=_bot_link(bot_username) + "?start=new")]
    return InlineKeyboardMarkup(inline_keyboard=[row, second])


async def post_listing(bot: Bot, listing: dict, team: dict | None, username: str | None) -> None:
    """Posts a new listing into the community topic, if one is set."""
    target = await db.get_setting(SETTING)
    if not target or listing_country(listing) != target.get("country", DEFAULT):
        return
    lang = target.get("lang", "ru")
    me = await bot.get_me()
    rating = None
    if listing.get("user_tg_id"):  # website sellers have no reviews yet
        try:
            rating = await db.seller_rating(listing["user_tg_id"])
        except Exception:  # alerts_reviews.sql not applied yet
            rating = None
    text = f"{t('community_new', lang)}\n\n{format_listing(listing, lang, team=team, username=username, rating=rating)}"
    kb = _post_kb(listing["id"], me.username, lang)
    photos = listing.get("photos") or []
    common = {"chat_id": target["chat_id"], "message_thread_id": target.get("thread_id"), "reply_markup": kb}
    msg = None
    if photos and len(text) <= 1024:
        try:
            msg = await bot.send_photo(photo=photos[0], caption=text, **common)
        except Exception:  # Telegram can't fetch some catalog images (WebP, slow hosts): text then
            logging.warning("photo post failed for listing %s, posting text", listing["id"])
    if msg is None:
        msg = await bot.send_message(text=text, disable_web_page_preview=True, **common)
    await db.set_community_post(listing["id"], {"chat_id": msg.chat.id, "message_id": msg.message_id})


async def remove_post(bot: Bot, listing: dict | None) -> None:
    """Deletes a listing's community post, if it has one. Never raises."""
    post = (listing or {}).get("community_post")
    if not post:
        return
    try:
        await bot.delete_message(post["chat_id"], post["message_id"])
    except Exception:  # already deleted by the group's admins, or the bot lost the right
        logging.warning("could not delete community post of listing %s", listing.get("id"))


@router.message(Command("here", "nothere"))
async def set_topic(message: Message, lang: str) -> None:
    if message.from_user is None or message.from_user.id not in await db.moderator_ids():
        return  # only Almasu admins choose where the bot posts
    if message.text and message.text.split()[0].split("@")[0] == "/nothere":
        await db.set_setting(SETTING, None)
        await message.reply(t("community_off", lang))
        return
    thread = message.message_thread_id if message.is_topic_message else None
    await db.set_setting(SETTING, {"chat_id": message.chat.id, "thread_id": thread, "lang": "ru",
                                   "title": message.chat.title})
    await message.reply(t("community_on", lang, chat=escape(message.chat.title or "")))


@router.message(Command("find"))
async def find_in_group(message: Message, command: CommandObject, bot: Bot, lang: str) -> None:
    from app.handlers.finder import answer
    await answer(message, bot, command.args or "", lang, quiet=False)


@router.message(F.photo, F.caption)
async def offer_with_photo(message: Message, bot: Bot, state: FSMContext, user: dict | None, lang: str) -> None:
    """"Продаю ..." under a photo: a listing preview (handlers/quick.py)."""
    from app.handlers.quick import offer
    await offer(message, bot, state, user, lang)


@router.message(F.text, ~F.text.startswith("/"))
async def requests_in_group(message: Message, bot: Bot, state: FSMContext, user: dict | None, lang: str) -> None:
    """"Продаю ...": a listing preview. A message that mentions the bot, or reads
    like "ищу ...": answer if something matches."""
    from app.handlers.finder import answer, is_request
    from app.handlers.quick import offer
    if await offer(message, bot, state, user, lang):
        return
    me = await bot.me()
    mention = f"@{me.username}".lower()
    text = message.text
    if mention in text.lower():
        query = re.sub(re.escape(mention), " ", text, flags=re.IGNORECASE)
        await answer(message, bot, query, lang, quiet=False)
    elif is_request(text):
        await answer(message, bot, text, lang, quiet=True)


@router.message(F.text.startswith("/"))
async def point_to_private_chat(message: Message, bot: Bot, lang: str) -> None:
    """Someone called the bot in the group: answer once, briefly, with a link."""
    me = await bot.get_me()
    first = (message.text or "").split()[0]
    if "@" in first and first.split("@", 1)[1].lower() != (me.username or "").lower():
        return  # a command for another bot
    await message.reply(t("community_go_private", lang, link=_bot_link(me.username)), disable_web_page_preview=True)


@router.message()
async def ignore(message: Message) -> None:
    """Anything else in a group is none of the bot's business."""
