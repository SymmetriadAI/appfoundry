-- The server must authorize this exact scope, including live membership, before setting it.
create policy scoped_files on af_storage.files for select using (
  removed_at is null and owner_kind = current_setting('af.kind', true)
  and owner_id = current_setting('af.owner', true)
  and nullif(current_setting('af.actor', true), '') is not null
  and (owner_kind = 'organization' or owner_id = current_setting('af.actor', true))
);
