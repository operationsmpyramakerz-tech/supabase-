-- Apply before the SH update. Leaves existing registrations and ID photos unchanged.
begin;
alter table public.event_team_members
  add column if not exists profile_photo_path text,
  add column if not exists registration_payment_method text
    check (registration_payment_method in ('instapay', 'wallet', 'none'));
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('event-team-profile-photos', 'event-team-profile-photos', false, 524288,
        array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
-- Never give anonymous or authenticated browser roles access to this bucket,
-- even if another permissive storage policy already exists in this deployment.
drop policy if exists "event_team_profile_photos_private" on storage.objects;
create policy "event_team_profile_photos_private" on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id <> 'event-team-profile-photos')
  with check (bucket_id <> 'event-team-profile-photos');
notify pgrst, 'reload schema';
commit;
