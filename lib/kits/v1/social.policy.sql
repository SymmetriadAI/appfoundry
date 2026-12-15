-- Only expose active relationships to the current personal viewer.
create policy current_relations on af_social.relations for select using (
  current_setting('af.kind', true) = 'user' and viewer_id = current_setting('af.actor', true)
  and viewer_id = current_setting('af.owner', true) and follow = 'approved'
  and not blocked_by_viewer and not blocked_by_author
);
