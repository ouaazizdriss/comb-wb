-- Who created an account (the inviter, or the Admin who made a service identity). Approvals use it:
-- the person who created a service identity holds its token, so they cannot be the "second person"
-- for a request that identity authored.
alter table users add column created_by uuid references users(id) on delete set null;

-- Backfill from what is already recorded: the first invite of each invited member.
update users u set created_by = i.created_by
  from (select distinct on (user_id) user_id, created_by from team_invites order by user_id, expires_at) i
 where i.user_id = u.id and u.created_by is null;
