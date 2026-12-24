-- GTM outreach metrics: how many emails, LinkedIn messages and WhatsApp
-- messages each person sent on a day, logged by hand (calls already have
-- their own records). One row per person, day and channel; logging again
-- for the same day replaces the number. Only adds a table.

create table if not exists crm_outreach_logs (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references crm_users (id) on delete cascade,
  day        date not null,
  channel    text not null check (channel in ('email', 'linkedin', 'whatsapp')),
  count      integer not null check (count >= 0 and count <= 5000),
  note       text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, day, channel)
);
create index if not exists crm_outreach_logs_day_idx on crm_outreach_logs (day);
alter table crm_outreach_logs enable row level security;
