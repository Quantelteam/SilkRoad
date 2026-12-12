from aiogram import F, Router

from app.config import ALERTS_ENABLED

from app.handlers import (alerts, common, community, deals, finder, listing_create, moderation, my_listings,
                          parts_picker, registration)


def build_router() -> Router:
    """Groups get the community router only. In private chats: commands first so
    they work inside any step, catch-all last."""
    private = Router()
    private.message.filter(F.chat.type == "private")
    private.callback_query.filter(F.message.chat.type == "private")
    private.include_routers(
        moderation.router,
        deals.router,
        *([alerts.router] if ALERTS_ENABLED else []),
        registration.router,
        common.commands,
        listing_create.router,
        my_listings.router,
        parts_picker.router,
        finder.router,
        common.fallback,
    )
    router = Router()
    router.include_routers(community.router, private)
    return router
