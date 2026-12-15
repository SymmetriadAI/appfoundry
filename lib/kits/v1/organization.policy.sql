-- Invitation redemption and membership changes use privileged server transactions.
create policy own_membership on af_organization.memberships for select using (
  current_setting('af.kind', true) = 'organization' and status = 'active'
  and organization_id = current_setting('af.owner', true)
  and user_id = current_setting('af.actor', true)
);
