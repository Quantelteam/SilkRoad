"""A listing from one message, in the private chat or in the community group.

"Продаю мотор goBILDA 312 за 15000" (or a photo with that caption): the bot
finds the part in the catalog, reads the price and condition, and replies with
a preview and a Publish button that only the author can press. In the group the
author's message is then replaced by the bot's card in the Marketplace topic.
"""

import logging
import re

from aiogram import Bot, F, Router
from aiogram.fsm.context import FSMContext
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message

from app.country import user_country
from app import db, quick, search
from app.handlers.listing_create import _preview, create_and_announce, send_published, upload_photos
from app.handlers.parts_picker import _program
from app.i18n import t
from app.keyboards import site_link
from app.photos import upload_telegram_photos
from app.texts import format_listing, part_label

router = Router()

KEY = "quick"


def _kb(src: int, lang: str, alternatives: bool) -> InlineKeyboardMarkup:
    rows = [[InlineKeyboardButton(text=t("btn_publish", lang), callback_data=f"qk:pub:{src}")]]
    if alternatives:
        rows.append([InlineKeyboardButton(text=t("btn_quick_other_part", lang), callback_data=f"qk:alt:{src}")])
    rows.append([InlineKeyboardButton(text=t("btn_cancel", lang), callback_data=f"qk:no:{src}")])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def _preview_text(draft: dict, lang: str, group: bool) -> str:
    hint = t("quick_hint_group" if group else "quick_hint", lang)
    return f"{t('quick_check', lang)}\n\n{format_listing(_preview(draft), lang)}\n\n{hint}"


def _drop(text: str, raw: str | None) -> str:
    if not raw:
        return text
    return re.sub(rf"(?<!\d){re.escape(raw)}(?!\d)", " ", text).strip()


async def _part(parts: list[dict], words: str) -> tuple[dict | None, list[int]]:
    found = quick.match_part(words, parts) if words else []
    if not found:
        return None, []
    return await db.get_part(found[0]["id"]), [p["id"] for p in found]


async def offer(message: Message, bot: Bot, state: FSMContext, user: dict | None, lang: str) -> bool:
    """Handles the message if it reads like an offer. Returns False otherwise."""
    text = message.text or message.caption or ""
    parsed = quick.parse(text)
    if not parsed:
        return False
    group = message.chat.type != "private"
    if not user:
        me = await bot.me()
        kb = InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(
            text=t("btn_quick_register", lang), url=f"https://t.me/{me.username}?start=new")]])
        await message.reply(t("quick_register" if group else "register_first", lang),
                            reply_markup=kb if group else None)
        return True
    if not parsed["have"]:
        await message.reply(t("quick_need_part", lang))
        return True

    program = _program(user)
    parts = [p for p in await search._catalog() if p.get("program") == program]
    have_part, candidates = await _part(parts, parsed["have"])
    price = parsed["price_kzt"]
    raw_price = None
    if parsed["type"] == "sell" and price is None:
        price = quick.pick_price(parsed["bare"], have_part)
        raw_price = next((raw for value, raw in reversed(parsed["bare"]) if value == price), None)
    want_part, _ = await _part(parts, parsed["want"])
    photo_id = message.photo[-1].file_id if message.photo else None
    image = None if photo_id else next((p["image"] for p in (have_part, want_part) if p and p.get("image")), None)

    typed = _drop(parsed["have"], raw_price)[:quick.MAX_TEXT]
    draft = {
        "src": message.message_id,
        "country": user_country(user),
        "chat": message.chat.id,
        "type": parsed["type"],
        "have_part": have_part,
        "have_text": None if have_part else typed or None,
        "want_part": want_part,
        "want_text": None if want_part or not parsed["want"] else parsed["want"],
        "price_kzt": price,
        "condition": parsed["condition"],
        "photo_ids": [photo_id] if photo_id else [],
        "default_photo": image,
        "candidates": candidates,
        "words": typed or parsed["have"][:quick.MAX_TEXT],
    }
    if not draft["have_part"] and not draft["have_text"]:
        await message.reply(t("quick_need_part", lang))
        return True
    await state.update_data(**{KEY: draft})
    await message.reply(_preview_text(draft, lang, group), reply_markup=_kb(draft["src"], lang, bool(candidates)),
                        disable_web_page_preview=True)
    return True


async def _draft(call: CallbackQuery, state: FSMContext, lang: str) -> dict | None:
    """The author's draft for the pressed preview; anyone else gets a short note."""
    src = call.data.split(":")[2]
    draft = (await state.get_data()).get(KEY)
    if not draft or str(draft.get("src")) != src or draft.get("chat") != call.message.chat.id:
        await call.answer(t("quick_not_yours", lang), show_alert=True)
        return None
    return draft


@router.callback_query(F.data.startswith("qk:no:"))
async def cancel(call: CallbackQuery, state: FSMContext, lang: str) -> None:
    if await _draft(call, state, lang) is None:
        return
    await state.update_data(**{KEY: None})
    await call.answer(t("cancelled", lang))
    try:
        await call.message.delete()
    except Exception:
        await call.message.edit_text(t("cancelled", lang))


@router.callback_query(F.data.startswith("qk:alt:"))
async def alternatives(call: CallbackQuery, state: FSMContext, lang: str) -> None:
    draft = await _draft(call, state, lang)
    if draft is None:
        return
    src = draft["src"]
    rows = []
    for part_id in draft.get("candidates") or []:
        part = await db.get_part(part_id)
        if part:
            rows.append([InlineKeyboardButton(text=part_label(part)[:60], callback_data=f"qk:pt:{src}:{part_id}")])
    rows.append([InlineKeyboardButton(text=t("btn_quick_as_typed", lang, words=draft["words"][:30]),
                                      callback_data=f"qk:raw:{src}")])
    await call.message.edit_reply_markup(reply_markup=InlineKeyboardMarkup(inline_keyboard=rows))
    await call.answer()


async def _show(call: CallbackQuery, state: FSMContext, draft: dict, lang: str) -> None:
    await state.update_data(**{KEY: draft})
    group = call.message.chat.type != "private"
    await call.message.edit_text(_preview_text(draft, lang, group),
                                 reply_markup=_kb(draft["src"], lang, bool(draft.get("candidates"))),
                                 disable_web_page_preview=True)
    await call.answer()


@router.callback_query(F.data.startswith("qk:pt:"))
async def pick(call: CallbackQuery, state: FSMContext, lang: str) -> None:
    draft = await _draft(call, state, lang)
    if draft is None:
        return
    part_id = int(call.data.split(":")[3])
    if part_id not in (draft.get("candidates") or []):
        await call.answer(t("stale_step", lang), show_alert=True)
        return
    part = await db.get_part(part_id)
    draft.update(have_part=part, have_text=None)
    if not draft["photo_ids"]:
        draft["default_photo"] = (part or {}).get("image")
    await _show(call, state, draft, lang)


@router.callback_query(F.data.startswith("qk:raw:"))
async def as_typed(call: CallbackQuery, state: FSMContext, lang: str) -> None:
    draft = await _draft(call, state, lang)
    if draft is None:
        return
    draft.update(have_part=None, have_text=draft["words"])
    if not draft["photo_ids"]:
        draft["default_photo"] = (draft.get("want_part") or {}).get("image")
    await _show(call, state, draft, lang)


@router.callback_query(F.data.startswith("qk:pub:"))
async def publish(call: CallbackQuery, state: FSMContext, bot: Bot, user: dict | None, lang: str) -> None:
    draft = await _draft(call, state, lang)
    if draft is None:
        return
    if not user:
        await call.answer(t("register_first", lang), show_alert=True)
        return
    await state.update_data(**{KEY: None})  # a second press must not post twice
    await call.answer()
    await call.message.edit_reply_markup(reply_markup=None)

    group = call.message.chat.type != "private"
    if not group:
        photo_urls = await upload_photos(bot, call.message, draft["photo_ids"], lang)
    else:  # no "uploading..." chatter in the group
        try:
            photo_urls = await upload_telegram_photos(bot, draft["photo_ids"])
        except Exception:
            logging.exception("photo upload failed")
            photo_urls = []
    full = await create_and_announce(bot, user, call.from_user, draft, photo_urls)

    if not group:
        await send_published(call.message, full, lang)
        return

    target = await db.get_setting("community") or {}
    if target.get("chat_id") == call.message.chat.id:
        # The bot's card is in the topic now: the raw message and the preview go.
        for message_id in (draft["src"], call.message.message_id):
            try:
                await bot.delete_message(call.message.chat.id, message_id)
            except Exception:
                logging.warning("could not delete message %s in the community", message_id)
        try:
            await bot.send_message(call.from_user.id, t("quick_published_dm", lang, id=full["id"]))
        except Exception:
            pass  # the author never opened the private chat
        return
    url = site_link(full["id"])
    kb = InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(
        text=t("btn_view_on_website", lang), url=url)]]) if url else None
    await call.message.edit_text(t("quick_published", lang, id=full["id"]), reply_markup=kb)
