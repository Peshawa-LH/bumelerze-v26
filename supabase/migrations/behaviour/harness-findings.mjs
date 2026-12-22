// Stand-ins for the behaviour tests of 0094, on top of the felt harness: the
// public tables an earthquake is read through, with their live read rules
// (0077, 0023, 0006, 0064), the two public views, the hub numbers and the
// felt-report review (0086), and the way answers are stored (0067), all
// taken from the real migration files.
import { slice } from "./harness.mjs";
import { feltDatabase } from "./harness-felt.mjs";

const BASE = `
alter table public.events
  add column hub_featured boolean not null default false,
  add column sig integer,
  add column updated_at timestamptz,
  add column created_at timestamptz not null default now();
alter table public.event_source_records
  add column author_agency text,
  add column magnitude_author text,
  add column provider_updated_at timestamptz;
alter table public.felt_reports
  add column excluded_by uuid, add column excluded_reason text, add column excluded_note text,
  add column withdrawn_by uuid, add column restored_at timestamptz;
alter table public.hidden_events enable row level security;

create table public.shakemap_products (
  product_id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (event_id)
);
create table public.felt_cells (
  event_id uuid not null references public.events (event_id),
  geohash text not null, precision smallint not null default 5,
  n_reports integer not null default 0, n_tier2 integer not null default 0,
  cdi numeric(3, 1), version integer not null default 1,
  computed_at timestamptz not null default now(),
  primary key (event_id, geohash, version)
);
create table public.event_comments (
  comment_id uuid primary key default gen_random_uuid(),
  event_id uuid, user_id uuid, status text not null default 'visible', account_deleted_at timestamptz
);
create function public.is_suspended(p uuid) returns boolean language sql stable as $$ select false $$;
create table public.felt_towns (town_id text primary key, lat double precision, lon double precision);
insert into public.felt_towns values ('erbil', 36.19, 44.01);
create table public.felt_report_details (
  detail_id uuid primary key default gen_random_uuid(),
  felt_report_id uuid not null unique references public.felt_reports (report_id) on delete cascade,
  situation text, felt_answer text, others_felt_answer text, motion_answer text, reaction_answer text,
  stand_answer text, shelf_answer text, picture_answer text, furniture_answer text,
  building_damage_level smallint, damage_typology text, road_damage_level smallint,
  raw_answers jsonb not null
);
create table public.felt_comments (report_id uuid, user_id uuid, body text);

alter table public.events enable row level security;
alter table public.event_source_records enable row level security;
alter table public.shakemap_products enable row level security;
alter table public.felt_cells enable row level security;
grant select on public.events, public.event_source_records, public.shakemap_products, public.felt_cells
  to anon, authenticated;
create policy events_public_select on public.events
  for select to anon, authenticated using (status <> 'unconfirmed');
create policy event_source_records_public_select on public.event_source_records
  for select to anon, authenticated using (review_status <> 'deleted');
create policy shakemap_products_public_select on public.shakemap_products
  for select to anon, authenticated using (true);
`;

/** The rules as they are live before 0094. */
export async function findingsDatabase() {
  const db = await feltDatabase();
  await db.exec(BASE);
  const parts = [
    ["0023_event_source_provenance.sql", "create view public.events_with_sources as", "comment on view public.events_with_sources"],
    ["0064_share_safe_withdraw.sql", "create or replace function public.felt_cell_is_latest(", "-- 10. Download my data"],
    ["0086_felt_report_review.sql", "create or replace function public.felt_review_set(", "-- 7. Admin: one report"],
    ["0086_felt_report_review.sql", "create or replace function public.event_hub_summary(", "-- felt_report_is_live (0064 body)"],
    ["0067_ops_and_hygiene.sql", "create or replace function public.submit_felt_report_details(", "revoke all on function public.submit_felt_report_details"],
  ];
  for (const [file, start, end] of parts) {
    await db.exec(slice(file, start, end));
  }
  await db.exec(`alter view public.events_with_sources set (security_invoker = on);
    grant select on public.events_with_sources to anon, authenticated;
    revoke all on function public.felt_review_set(text[]) from public, anon, authenticated;`);
  return db;
}

/** Every public way to read one earthquake, as a visitor without a session:
 * how much each answers (0 or null = nothing). */
export async function publicReads(db, eventId) {
  const count = (table) =>
    `(select count(*)::int from public.${table} where event_id = '${eventId}')`;
  await db.exec("set role anon");
  try {
    const result = await db.query(`select
      ${count("events")} as events,
      ${count("events_with_sources")} as events_with_sources,
      ${count("event_source_records")} as source_records,
      ${count("shakemap_products")} as shakemaps,
      ${count("felt_cells")} as felt_cells,
      ${count("felt_cells_public")} as felt_cells_public,
      (public.event_hub_summary('${eventId}') ->> 'people')::int as hub_people,
      (public.event_hub_summary('${eventId}') ->> 'comments')::int as hub_comments,
      (public.event_hub_summary('${eventId}') ->> 'featured')::boolean::int as hub_featured,
      (select count(*)::int from public.event_felt_towns('${eventId}')) as towns,
      case when public.event_felt_timeline('${eventId}') is null then 0 else 1 end as timeline`);
    return result.rows[0];
  } finally {
    await db.exec("reset role");
  }
}
