-- Posting on the website: sellers sign in with Google (Supabase Auth) and post
-- through the bot's /api/web, which checks every field and writes with the
-- service key. Nobody writes to these tables from the browser; RLS stays closed.
-- Run after countries.sql. Safe to re-run.

create table if not exists web_sellers (
    auth_id      uuid        primary key,   -- auth.users.id
    email        text,
    name         text        not null,
    contact_kind text        not null check (contact_kind in ('line', 'instagram', 'telegram', 'phone')),
    contact      text        not null,
    program      text        not null default 'FTC' check (program in ('FTC', 'FLL')),
    country      text        not null default 'KZ' check (country in ('KZ', 'TH')),
    city         text        not null,
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now()
);
alter table web_sellers enable row level security;

-- A listing belongs to a Telegram user or to a website seller.
alter table listings alter column user_tg_id drop not null;
alter table listings add column if not exists web_seller uuid references web_sellers (auth_id) on delete cascade;
alter table listings drop constraint if exists listings_seller_check;
alter table listings add constraint listings_seller_check
    check (user_tg_id is not null or web_seller is not null);
create index if not exists listings_web_seller_idx on listings (web_seller, status);

-- Same view as countries.sql, plus the website seller's name and the contact
-- they chose to show. Users join with LEFT JOIN now: web listings have none.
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
    (SELECT count(*) FROM reviews r WHERE r.seller_tg_id = l.user_tg_id AND r.vote = -1)::int AS seller_down,
    l.country,
    w.name AS seller_name,
    w.contact_kind,
    w.contact
   FROM listings l
     LEFT JOIN teams t ON t.id = l.team_id
     LEFT JOIN users u ON u.tg_id = l.user_tg_id
     LEFT JOIN web_sellers w ON w.auth_id = l.web_seller
     LEFT JOIN parts hp ON hp.id = l.have_part_id
     LEFT JOIN parts wp ON wp.id = l.want_part_id
  WHERE l.status = 'active';

grant select on listings_public to anon, authenticated;
