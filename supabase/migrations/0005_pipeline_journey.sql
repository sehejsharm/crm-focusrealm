-- The deal journey: the steps every lead moves through, shown on the
-- Pipeline page. Built-in steps (system_key set) follow the CRM's own data:
-- calls, qualification, Legion meetings and closing. Founders can rename
-- and recolour them, and add their own steps anywhere in between (e.g.
-- "Proposal sent", "Contract sent"), which leads are moved into by hand.
-- Only adds a table, two columns and a trigger; no existing data changes.

create table if not exists crm_pipeline_steps (
  id          uuid primary key default gen_random_uuid(),
  system_key  text unique,
  label       text not null,
  description text,
  color       text not null default '#1a6ae0',
  position    integer not null,
  created_by  uuid references crm_users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table crm_pipeline_steps enable row level security;

insert into crm_pipeline_steps (system_key, label, description, color, position) values
  ('prospect',     'Prospect',        'Not contacted yet',                        '#94a3b8', 100),
  ('initial_call', 'Initial call',    'Called at least once, being worked',       '#38a3f0', 200),
  ('qualified',    'Qualified',       'Checklist complete, handed to Legion',     '#1a6ae0', 300),
  ('meet_1',       'Meeting 1',       'First Legion meeting',                     '#4f46e5', 400),
  ('meet_2',       'Meeting 2',       'Second Legion meeting',                    '#6d28d9', 500),
  ('meet_3',       'Meeting 3',       'Third Legion meeting',                     '#7c3aed', 600),
  ('won',          'Contract signed', 'Deal closed and the contract is signed',   '#059669', 1000)
on conflict (system_key) do nothing;

-- Two common steps between the last meeting and the signature, to start with.
insert into crm_pipeline_steps (label, description, color, position)
select v.label, v.description, v.color, v.position
from (values
  ('Proposal sent', 'Proposal or quote shared with the client', '#0d9488', 700),
  ('Contract sent', 'Contract sent, waiting for the signature',  '#d97706', 800)
) as v(label, description, color, position)
where not exists (select 1 from crm_pipeline_steps where system_key is null);

-- A step a lead was moved into by hand (a founder-added step).
alter table crm_contacts add column if not exists journey_step_id uuid references crm_pipeline_steps (id) on delete set null;
alter table crm_contacts add column if not exists journey_step_at timestamptz;

-- When a lead's milestone changes (qualified, a Legion meeting), the hand-set
-- step no longer applies: the built-in step takes over again.
create or replace function crm_contacts_clear_journey_step() returns trigger language plpgsql as $$
begin
  if new.stage is distinct from old.stage and new.journey_step_id is not distinct from old.journey_step_id then
    new.journey_step_id := null;
    new.journey_step_at := null;
  end if;
  return new;
end
$$;
drop trigger if exists crm_contacts_clear_journey_step on crm_contacts;
create trigger crm_contacts_clear_journey_step before update on crm_contacts
  for each row execute function crm_contacts_clear_journey_step();
