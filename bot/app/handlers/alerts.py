"""Part alerts: "tell me when someone puts this part up".

A user subscribes from the menu (🔔), with /alerts, or from the website's
catalog (a link that opens the bot with /start p<part number>). When a listing that
offers a part goes up, everyone waiting for it gets a message, and so do the
authors of open "wanted" listings for that catalog part.
"""

import logging
from html import escape

from aiogram import Bot, F, Router
from aiogram.filters import Command, CommandObject, CommandStart
from aiogram.fsm.context import FSMContext
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message

from app.country import DEFAULT, listing_country
from app import db
from app.handlers.parts_picker import RESOLVERS, ask_part
from app.i18n import t
from app.keyboards import ALERTS, contact_link, inline, site_link
from app.states import Alerts
from app.texts import format_listing, part_label, part_words

router = Router()

MAX_NOTIFY = 200


def _alert_label(alert: dict) -> str:
    return part_label(alert["part"]) if alert.get("part") else alert.get("query") or "-"


async def _show(message: Message, tg_id: int, lang: str, edit: bool = False) -> None:
    alerts = await db.user_alerts(tg_id)
    if alerts:
        lines = [t("alerts_list", lang)] + [f"• {escape(_alert_label(a))}" for a in alerts]
        text = "\n".join(lines)
    else:
        text = t("alerts_empty", lang)
    rows = [[(f"✖️ {_alert_label(a)[:40]}", f"al:del:{a['id']}")] for a in alerts]
    if len(alerts) < db.MAX_ALERTS:
        rows.insert(0, [(t("btn_alert_add", lang), "al:add")])
    if edit:
        await message.edit_text(text, reply_markup=inline(rows))
    else:
        await message.answer(text, reply_markup=inline(rows))


@router.message(Command("alerts"))
@router.message(F.text.in_(ALERTS))
async def alerts_menu(message: Message, state: FSMContext, lang: str) -> None:
    await state.clear()
    await _show(message, message.from_user.id, lang)


@router.message(CommandStart(deep_link=True, magic=F.args.regexp(r"^p[A-Za-z0-9_-]{1,60}$")))
async def alert_from_site(message: Message, command: CommandObject, state: FSMContext, lang: str) -> None:
    await state.clear()
    part = await db.find_part_by_sku(command.args[1:])
    if part is None:
        await message.answer(t("part_gone", lang))
        return
    added = await db.add_alert(message.from_user.id, part_id=part["id"])
    key = "alert_added" if added else "alert_exists"
    await message.answer(t(key, lang, part=escape(part_label(part))),
                         reply_markup=inline([[(t("btn_alerts", lang), "al:list")]]))


@router.callback_query(F.data == "al:list")
async def list_callback(call: CallbackQuery, state: FSMContext, lang: str) -> None:
    await state.clear()
    await _show(call.message, call.from_user.id, lang)
    await call.answer()


@router.callback_query(F.data == "al:add")
async def add_callback(call: CallbackQuery, state: FSMContext, lang: str) -> None:
    await call.answer()
    if len(await db.user_alerts(call.from_user.id)) >= db.MAX_ALERTS:
        await call.message.answer(t("alerts_full", lang, max=db.MAX_ALERTS))
        return
    await call.message.edit_reply_markup(reply_markup=None)
    await state.clear()
    await ask_part(call.message, state, t("alert_ask", lang), "alert", Alerts.part, lang)
    await state.update_data(tg_id=call.from_user.id)


async def _resolve_alert(message: Message, state: FSMContext,
                         part: dict | None, text: str | None, lang: str) -> None:
    data = await state.get_data()
    await state.clear()
    label = part_label(part) if part else text
    added = await db.add_alert(data["tg_id"], part_id=part["id"] if part else None,
                               query=None if part else text)
    key = "alert_added" if added else "alert_exists"
    await message.answer(t(key, lang, part=escape(label or "-")),
                         reply_markup=inline([[(t("btn_alerts", lang), "al:list")]]))


RESOLVERS["alert"] = _resolve_alert


@router.callback_query(F.data.startswith("al:del:"))
async def delete_callback(call: CallbackQuery, lang: str) -> None:
    await db.delete_alert(int(call.data.split(":")[2]), call.from_user.id)
    await call.answer(t("alert_deleted", lang))
    await _show(call.message, call.from_user.id, lang, edit=True)


async def notify_alerts(bot: Bot, listing: dict, seller_tg_id: int) -> None:
    """Tells everyone waiting for the part this listing offers. Never raises."""
    if listing.get("type") == "wanted":
        return
    part = listing.get("have_part")
    words = part_words(part, listing.get("have_text"))
    if not words:
        return
    try:
        ids = await db.alert_recipients(part["id"] if part else None, words)
    except Exception:
        logging.exception("alert lookup failed for listing %s", listing.get("id"))
        return
    ids.discard(seller_tg_id)
    try:  # a part in Thailand is no news for a team in Kazakhstan
        countries = await db.user_countries(list(ids))
        ids = {i for i in ids if countries.get(i, DEFAULT) == listing_country(listing)}
    except Exception:
        logging.exception("country lookup failed for listing %s", listing.get("id"))
    if not ids:
        return
    me = await bot.get_me()
    langs = await db.get_langs(list(ids))
    for tg_id in list(ids)[:MAX_NOTIFY]:
        lang = langs.get(tg_id, "ru")
        rows = [[InlineKeyboardButton(text=t("btn_contact_seller", lang),
                                      url=contact_link(me.username, listing["id"]))]]
        url = site_link(listing["id"])
        if url:
            rows.append([InlineKeyboardButton(text=t("btn_on_website", lang), url=url)])
        try:
            await bot.send_message(tg_id, f"{t('alert_hit', lang)}\n\n{format_listing(listing, lang)}",
                                   reply_markup=InlineKeyboardMarkup(inline_keyboard=rows))
        except Exception:  # they blocked the bot, or never started it
            logging.info("could not send alert to %s", tg_id)
