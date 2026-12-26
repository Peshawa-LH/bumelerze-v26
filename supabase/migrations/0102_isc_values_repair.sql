-- Migration 0102: give earthquakes their agency's values back where a record
-- ISC only passed on (from IDC and others) had replaced them. The feed
-- function no longer lets that happen (ingest-events/derivation.ts); a record
-- that does not change is not looked at again, so the ones already affected
-- are corrected here, once. Apply AFTER the function is deployed.
--
-- The database's own election picks the values: USGS, EMSC, GEOFON, ... ISC
-- last. ISC's own bulletin and earthquakes only ISC lists stay as they are.
-- Safe to run again.

do $repair$
declare
  v_event uuid;
begin
  for v_event in
    select e.event_id
    from public.events e
    where e.merged_into is null
      and exists (
        select 1
        from public.event_source_records i
        where i.event_id = e.event_id
          and i.provider = 'isc'
          and (
            (i.source_record_id = e.magnitude_source_id
              and upper(coalesce(i.magnitude_author, '')) <> 'ISC')
            or (i.source_record_id = e.location_source_id
              and upper(coalesce(i.author_agency, '')) <> 'ISC')
          )
      )
      and exists (
        select 1
        from public.event_source_records o
        where o.event_id = e.event_id
          and o.provider in ('usgs', 'emsc', 'geofon')
          and o.review_status <> 'deleted'
          and o.verified_at is not null
          and o.parsed_magnitude is not null
      )
  loop
    perform public.reelect_event_canonical(v_event);
  end loop;
end
$repair$;
