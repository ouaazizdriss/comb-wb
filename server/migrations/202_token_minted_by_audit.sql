-- Migration 201 attributed every existing service-identity token to the identity's creator. Where the
-- audit trail recorded who actually made the token (kind TOKEN, action create), use that instead.
with made as (
  select distinct on (t.id) t.id, l.actor_id
    from api_tokens t
    join users u on u.id = t.user_id and u.role = 'Service'
    join audit_log l on l.kind = 'TOKEN' and l.status = 'ok' and l.target = u.email
                    and l.detail->>'action' = 'create' and l.detail->>'prefix' = t.prefix
    join users m on m.id = l.actor_id
   order by t.id, l.at desc
)
update api_tokens t set minted_by = made.actor_id from made where made.id = t.id;
