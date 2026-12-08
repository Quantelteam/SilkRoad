-- Almasu: part alerts and deal reviews. Safe to re-run.
--
-- part_alerts      "tell me when this part shows up": a catalog part, or words to match.
-- listing_contacts who asked the bot for a seller's contact ("Написать продавцу").
-- reviews          after a seller closes a listing and picks the buyer from those
--                  contacts, the buyer rates the deal 👍 or 👎. Only that buyer can vote,
--                  once, so a rating can't be stuffed.
--
-- All three are private: RLS on, no policies, only the bot's service key reads them.
-- The site gets the per-seller totals through listings_public (below).

create table if not exists part_alerts (
    id         bigserial   primary key,
    tg_id      bigint      not null,
    part_id    bigint      references parts (id) on delete cascade,
    query      text,
    created_at timestamptz not null default now(),
    check (part_id is not null or query is not null)
);
create unique index if not exists part_alerts_user_part on part_alerts (tg_id, part_id) where part_id is not null;
create unique index if not exists part_alerts_user_query on part_alerts (tg_id, lower(query)) where query is not null;
create index if not exists part_alerts_part on part_alerts (part_id);
alter table part_alerts enable row level security;

create table if not exists listing_contacts (
    listing_id  bigint      not null references listings (id) on delete cascade,
    buyer_tg_id bigint      not null,
    buyer_name  text,
    created_at  timestamptz not null default now(),
    primary key (listing_id, buyer_tg_id)
);
alter table listing_contacts enable row level security;

create table if not exists reviews (
    id           bigserial   primary key,
    listing_id   bigint      references listings (id) on delete set null,
    seller_tg_id bigint      not null,
    buyer_tg_id  bigint      not null,
    vote         smallint    check (vote in (-1, 1)),
    created_at   timestamptz not null default now(),
    voted_at     timestamptz,
    unique (listing_id, buyer_tg_id)
);
create index if not exists reviews_seller on reviews (seller_tg_id) where vote is not null;
alter table reviews enable row level security;

-- Same view as privacy.sql, plus the seller's 👍 / 👎 totals.
create or replace view listings_public as
 SELECT l.id,
    l.type,
    l.status,
    l.condition,
    l.price_kzt,
    l.note,
    l.photos,
    l.created_at,
    COALESCE(hp.name, l.have_text) AS have,
    hp.brand AS have_brand,
    hp.category AS have_category,
    COALESCE(wp.name, l.want_text) AS want,
    wp.brand AS want_brand,
    wp.category AS want_category,
    t.id AS team_id,
    t.program AS team_program,
    t.number AS team_number,
    t.name AS team_name,
    t.checked_at IS NOT NULL AS team_verified,
    l.city,
    u.username,
    (SELECT count(*) FROM reviews r WHERE r.seller_tg_id = l.user_tg_id AND r.vote = 1)::int AS seller_up,
    (SELECT count(*) FROM reviews r WHERE r.seller_tg_id = l.user_tg_id AND r.vote = -1)::int AS seller_down
   FROM listings l
     LEFT JOIN teams t ON t.id = l.team_id
     JOIN users u ON u.tg_id = l.user_tg_id
     LEFT JOIN parts hp ON hp.id = l.have_part_id
     LEFT JOIN parts wp ON wp.id = l.want_part_id
  WHERE l.status = 'active';

grant select on listings_public to anon, authenticated;
