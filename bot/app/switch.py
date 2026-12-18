"""Switch, Quattuor's mascot, as stickers: waving on /start, cheering when a
listing goes live. The files are static 512 px WEBP in assets/switch. The first
send uploads the file; after that the function instance reuses Telegram's file_id.
A sticker that fails to send never stops the message that follows it."""

import logging
import os

from aiogram.types import BufferedInputFile, Message

DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "switch")
POSES = ("wave", "cheer")
_file_ids: dict[str, str] = {}


async def send_switch(message: Message, pose: str) -> None:
    """Sends Switch in `pose` to the chat of `message`."""
    if pose not in POSES:
        raise ValueError(pose)
    try:
        sticker = _file_ids.get(pose)
        if sticker is None:
            with open(os.path.join(DIR, f"{pose}.webp"), "rb") as f:
                sticker = BufferedInputFile(f.read(), filename=f"{pose}.webp")
        sent = await message.answer_sticker(sticker)
        if sent.sticker:
            _file_ids[pose] = sent.sticker.file_id
    except Exception:  # noqa: BLE001 - a missing sticker is never worth a failed /start
        logging.warning("Switch sticker %s not sent", pose, exc_info=True)
