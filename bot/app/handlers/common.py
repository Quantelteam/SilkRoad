from aiogram import Bot, F, Router
from aiogram.filters import Command
from aiogram.fsm.context import FSMContext
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message

from app.country import user_country
from app import db
from app.handlers.community import remove_post

from app.config import settings
from app.i18n import LANG_PICKER_TEXT, t
from app.keyboards import LANGUAGE, WEBSITE, language_kb, main_menu, website_kb

# Commands work inside any step, so this router is included before the flows.
commands = Router()
# Everything the flows did not handle ends up here, so it is included last.
fallback = Router()


def help_text(lang: str) -> str:
    site_line = t("help_site_line", lang, url=settings.site_url) if settings.site_url else ""
    return t("help", lang, site_line=site_line)


@commands.message(Command("help"))
async def help_command(message: Message, lang: str) -> None:
    await message.answer(help_text(lang), reply_markup=main_menu(lang))


@commands.message(Command("lang"))
@commands.message(F.text.in_(LANGUAGE))
async def language_command(message: Message) -> None:
    # The choice is handled in handlers/registration.py (callback lang:<code>).
    await message.answer(LANG_PICKER_TEXT, reply_markup=language_kb())


@commands.message(Command("site"))
@commands.message(F.text.in_(WEBSITE))
async def website(message: Message, lang: str) -> None:
    kb = website_kb(lang)
    if kb is None:
        await message.answer(t("site_offline", lang), reply_markup=main_menu(lang))
        return
    await message.answer(t("site_intro", lang), reply_markup=kb)


@commands.message(Command("cancel"))
async def cancel_command(message: Message, state: FSMContext, lang: str) -> None:
    await state.clear()
    await message.answer(t("cancelled", lang), reply_markup=main_menu(lang))


@commands.callback_query(F.data == "cancel")
async def cancel_callback(call: CallbackQuery, state: FSMContext, lang: str) -> None:
    await state.clear()
    await call.message.edit_text(t("cancelled", lang))
    await call.message.answer(t("what_next", lang), reply_markup=main_menu(lang))
    await call.answer()


@commands.message(Command("forget"))
async def forget_command(message: Message, state: FSMContext, lang: str) -> None:
    await state.clear()
    kb = InlineKeyboardMarkup(inline_keyboard=[[
        InlineKeyboardButton(text=t("btn_forget_yes", lang), callback_data="fg:yes"),
        InlineKeyboardButton(text=t("btn_forget_no", lang), callback_data="fg:no"),
    ]])
    await message.answer(t("forget_confirm", lang), reply_markup=kb)


@commands.callback_query(F.data.in_({"fg:yes", "fg:no"}))
async def forget_decision(call: CallbackQuery, bot: Bot, state: FSMContext, lang: str) -> None:
    if call.data == "fg:no":
        await call.message.edit_text(t("forget_kept", lang))
        await call.answer()
        return
    tg_id = call.from_user.id
    me = await db.get_user(tg_id)
    if me and me.get("role") == "admin":
        await call.message.edit_text(t("forget_moderator", lang))
        await call.answer()
        return
    # Listings first (they point at the user): the chat post, then the row and its photos.
    rows = await db.user_listing_rows(tg_id)
    for row in rows:
        await remove_post(bot, row)
        await db.delete_listing(row["id"])
    await db.forget_user(tg_id)
    await state.clear()
    await call.message.edit_text(t("forget_done", lang, count=len(rows)))
    await call.answer()


@fallback.message()
async def unknown_message(message: Message, bot: Bot, state: FSMContext, user: dict | None, lang: str) -> None:
    text = message.text or ""
    if (text or message.caption) and not text.startswith("/") and await state.get_state() is None:
        from app.handlers.quick import offer
        if await offer(message, bot, state, user, lang):
            return
    if text and not text.startswith("/") and await state.get_state() is None:
        from app.handlers.finder import answer
        await answer(message, bot, text, lang, quiet=False, state=state, country=user_country(user))
        return
    if not user:
        await message.answer(t("send_start", lang))
        return
    await message.answer(t("use_menu", lang), reply_markup=main_menu(lang))


@fallback.callback_query()
async def stale_callback(call: CallbackQuery, lang: str) -> None:
    await call.answer(t("stale_step", lang), show_alert=True)
