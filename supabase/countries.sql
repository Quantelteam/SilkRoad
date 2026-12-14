-- Countries: one Almasu for Kazakhstan and Thailand.
-- Teams, solo sellers and listings get a country (KZ by default, so nothing
-- changes for Kazakhstan); the site and the bot show one country at a time.
-- Adds the 25 Thai FTC teams of the 2025-26 season (list from team Minerva).
-- Safe to re-run. Prices stay in listings.price_kzt, in the listing country's
-- currency: tenge for KZ, baht for TH.

alter table teams add column if not exists country text not null default 'KZ'
    check (country in ('KZ', 'TH'));
-- solo sellers have no team, so their country is their own
alter table users add column if not exists country text
    check (country in ('KZ', 'TH'));
alter table listings add column if not exists country text not null default 'KZ'
    check (country in ('KZ', 'TH'));
create index if not exists listings_country_idx on listings (country, status, created_at desc);

-- Thai teams come from the FIRST events list, not USTEM.
alter table teams drop constraint if exists teams_source_check;
alter table teams add constraint teams_source_check
    check (source in ('ustem', 'request', 'bot', 'ftc-events'));

insert into teams (program, number, name, city, country, source) values
  ('FTC', 22641, 'Nexer', 'Chiang Mai', 'TH', 'ftc-events'),
  ('FTC', 22999, 'KMUTNB GEARS', 'Bangkok', 'TH', 'ftc-events'),
  ('FTC', 24070, 'TERBO FORGE', 'Lampang', 'TH', 'ftc-events'),
  ('FTC', 24324, 'STRIVE', 'Chiang Mai', 'TH', 'ftc-events'),
  ('FTC', 24808, 'AbsoluteS', 'Chiang Mai', 'TH', 'ftc-events'),
  ('FTC', 24809, 'MINERVA', 'Chiang Mai', 'TH', 'ftc-events'),
  ('FTC', 28188, 'ALPHACOSMOS', 'Chiang Mai', 'TH', 'ftc-events'),
  ('FTC', 28189, 'MEP-BETA', 'Chiang Mai', 'TH', 'ftc-events'),
  ('FTC', 28191, 'Gamma', 'Chiang Mai', 'TH', 'ftc-events'),
  ('FTC', 32135, 'ASBGV Robotics Team', 'Samut Prakan', 'TH', 'ftc-events'),
  ('FTC', 32504, 'Shift High', 'Chiang Mai', 'TH', 'ftc-events'),
  ('FTC', 32606, 'Retroxi', 'Samut Prakan', 'TH', 'ftc-events'),
  ('FTC', 32713, 'KHONFUZION', 'Khon Kaen', 'TH', 'ftc-events'),
  ('FTC', 33158, 'LSP Robotics', 'Bangkok', 'TH', 'ftc-events'),
  ('FTC', 33165, 'LSP Monkey Mouse', 'Bangkok', 'TH', 'ftc-events'),
  ('FTC', 33634, 'Zenith X', 'Chiang Mai', 'TH', 'ftc-events'),
  ('FTC', 34243, 'Factor X', 'Khon Kaen', 'TH', 'ftc-events'),
  ('FTC', 36038, 'DigDugDuck', 'Khon Kaen', 'TH', 'ftc-events'),
  ('FTC', 36399, 'Night Fury', 'Bangkok', 'TH', 'ftc-events'),
  ('FTC', 37780, 'LUMINEX-GEN II', 'Chiang Mai', 'TH', 'ftc-events'),
  ('FTC', 38655, 'ZENITH-Y', 'Chiang Mai', 'TH', 'ftc-events'),
  ('FTC', 38804, 'Jimmy2077', 'Surat Thani', 'TH', 'ftc-events'),
  ('FTC', 39362, 'DreamTeam', 'Chiang Rai', 'TH', 'ftc-events'),
  ('FTC', 39385, 'KKW-ROBOT TEAM', 'Chaiyaphum', 'TH', 'ftc-events'),
  ('FTC', 39394, 'Exploding Buffalo', 'Bangkok', 'TH', 'ftc-events')
on conflict (program, number) do update
    set country = 'TH', name = excluded.name, city = excluded.city;

-- Same view as alerts_reviews.sql, plus the listing's country (last, so the
-- view can be replaced in place).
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
    l.country
   FROM listings l
     LEFT JOIN teams t ON t.id = l.team_id
     JOIN users u ON u.tg_id = l.user_tg_id
     LEFT JOIN parts hp ON hp.id = l.have_part_id
     LEFT JOIN parts wp ON wp.id = l.want_part_id
  WHERE l.status = 'active';

grant select on listings_public to anon, authenticated;
