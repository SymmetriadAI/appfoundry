-- Issue and revoke via the trusted server only. Readers need the exact token
-- in addition to the current identity and authorized resource namespace.
create policy current_link on af_links.grants for select using (
  recipient = current_setting('af.actor', true)
  and owner_kind = current_setting('af.kind', true) and owner_id = current_setting('af.owner', true)
  and digest = current_setting('af.link', true)
  and revoked_at is null and expires_at > statement_timestamp()
);
