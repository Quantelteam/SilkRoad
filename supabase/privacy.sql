-- Almasu privacy: the public read model only carries listings that are up right now.
-- Closed listings (and the @username on them) stay in the private listings table.
-- Same columns as before (solo_sellers.sql), plus the status filter. Safe to re-run.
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
    u.username
   FROM listings l
     LEFT JOIN teams t ON t.id = l.team_id
     JOIN users u ON u.tg_id = l.user_tg_id
     LEFT JOIN parts hp ON hp.id = l.have_part_id
     LEFT JOIN parts wp ON wp.id = l.want_part_id
  WHERE l.status = 'active';

grant select on listings_public to anon, authenticated;
