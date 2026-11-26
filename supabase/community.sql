-- The bot posts every new listing into one topic of a community group.
-- bot_settings holds where ("community": chat id, topic id, language); only the
-- bot's service key reads it. listings.community_post remembers the post, so
-- closing or removing a listing removes the post too.
create table if not exists bot_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table bot_settings enable row level security;

alter table listings add column if not exists community_post jsonb;
