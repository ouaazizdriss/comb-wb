-- Who created each API token. A person who made a token for a service identity holds a credential
-- for it, so they cannot be the second approver of what that identity submits.
alter table api_tokens add column minted_by uuid references users(id) on delete set null;

-- Existing tokens: a person's own tokens were made by them; a service identity's by its creator, when known.
update api_tokens t set minted_by = case when u.role = 'Service' then u.created_by else u.id end
  from users u where u.id = t.user_id;
