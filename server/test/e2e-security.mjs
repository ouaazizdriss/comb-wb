// End-to-end regression checks for the security hardening (origin pinning, account throttle, invite
// takeover, job and library role gates, four-eyes with service identities, DO blocks, redaction).
// Usage: BASE=http://127.0.0.1:8080 PUBLIC=<the server's COMB_PUBLIC_URL> node server/test/e2e-security.mjs
// Needs the seeded owner and demo connection (tools/seed.mjs).
const BASE = process.env.BASE ?? 'http://127.0.0.1:8080';
const PUBLIC = process.env.PUBLIC ?? BASE;
const OWNER = { email: 'owner@acme.test', password: 'correct horse battery staple' };
const PW = 'a long enough passphrase 42';
const run = Date.now().toString(36);
const check = (name, cond, info) => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' ' + JSON.stringify(info)?.slice(0, 500))); if (!cond) process.exitCode = 1; };

function client() {
  let cookie = '', csrf = '';
  const c = {
    async api(method, path, body, extra = {}) {
      const r = await fetch(BASE + '/api' + path, {
        method, headers: { 'content-type': 'application/json', cookie, ...(csrf ? { 'x-comb-csrf': csrf } : {}), ...extra },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const j = await r.json().catch(() => null);
      if (j?.csrfToken) csrf = j.csrfToken;
      return { status: r.status, body: j };
    },
    bearer: (token) => ({ api: (method, path, body) => c.api(method, path, body, { authorization: 'Bearer ' + token, cookie: '' }) }),
  };
  return c;
}
const tokenOf = (link) => link.split('/').pop();

const owner = client();
let r = await owner.api('POST', '/auth/login', OWNER);
check('owner signs in', r.status === 200, r.body);
const conns = (await owner.api('GET', '/connections')).body;
const conn = conns.find((c) => c.name === 'shop_demo') ?? conns[0];
const id = conn.id;

async function member(role, tag = '') {
  const email = `${role.toLowerCase()}${tag}.${run}@acme.test`;
  const inv = await owner.api('POST', '/team/invite', { email, role });
  const c = client();
  const acc = await c.api('POST', '/team/accept', { token: tokenOf(inv.body.link), name: role + ' Test', password: PW });
  check(`${role}${tag} joins`, acc.status === 200, acc.body);
  return Object.assign(c, { email, userId: inv.body.userId });
}
const admin = await member('Admin');
const viewer = await member('Viewer');

// ── Origin check is pinned to the public URL ────────────────────────────────
const otherHost = new URL(BASE).hostname === 'localhost' ? '127.0.0.1' : 'localhost';
const spoof = `http://${otherHost}:${new URL(BASE).port}`;
if (spoof !== new URL(PUBLIC).origin) {
  r = await owner.api('POST', '/notifications/read', {}, { origin: spoof, host: new URL(spoof).host });
  check('an Origin that only matches the Host header is refused', r.status === 403 && /Cross-origin/.test(r.body?.error ?? ''), r.body);
}
r = await owner.api('POST', '/notifications/read', {}, { origin: new URL(PUBLIC).origin });
check('the public origin is accepted', r.status !== 403, r.body);

// ── Invites: an Admin cannot take over or demote an Admin's pending invite ──
const pendingAdmin = await owner.api('POST', '/team/invite', { email: `pending.${run}@acme.test`, role: 'Admin' });
r = await admin.api('POST', `/team/members/${pendingAdmin.body.userId}/resend`, {});
check('admin cannot re-issue a pending Admin invite', r.status === 403 && !r.body?.link, r.body);
r = await admin.api('POST', '/team/invite', { email: `pending.${run}@acme.test`, role: 'Viewer' });
check('admin cannot demote a pending Admin by re-inviting', r.status === 403, r.body);
r = await owner.api('POST', `/team/members/${pendingAdmin.body.userId}/resend`, {});
check('owner can still resend it', r.status === 200 && !!r.body.link, r.body);

// ── Jobs and shared queries are not for read-only members ───────────────────
r = await viewer.api('POST', '/jobs', { name: 'viewer job ' + run, cron: '0 3 * * *', connectionId: id, sql: 'select 1' });
check('viewer cannot schedule a job', r.status === 403, r.body);
r = await owner.api('POST', '/library', { name: 'shared ' + run, sql: 'select 1', connectionId: id, visibility: 'shared' });
const libId = r.body?.id;
check('owner saves a shared query', r.status === 200 && !!libId, r.body);
r = await viewer.api('PUT', `/library/${libId}`, { sql: 'select 2' });
check('viewer cannot edit a shared query', r.status === 403, r.body);
r = await admin.api('PUT', `/library/${libId}`, { sql: 'select 3' });
check('an admin still can', r.status === 200, r.body);
await owner.api('DELETE', `/library/${libId}`);

// ── Integrations: details only for those who manage them ────────────────────
r = await viewer.api('GET', '/integrations');
check('viewer sees no integration hosts, key endings or errors', r.status === 200 && r.body.integrations.every((i) => !i.target && !i.last4 && !i.lastDelivery && !Object.keys(i.config ?? {}).length), r.body?.integrations?.[0]);

// ── Other sessions' statements are shown without their literal values ───────
r = await viewer.api('GET', `/roles/${id}/sessions?role=postgres`);
check('session list for a read-level user carries no string literals', r.status === 200 && r.body.every((s) => !/'[^']*'/.test(s.query)), r.body?.slice?.(0, 2));

// ── DO blocks need the typed confirmation ───────────────────────────────────
r = await owner.api('POST', `/connections/${id}/query`, { sql: "do $$ begin perform 1; end $$" });
check('DO asks for a typed confirmation', r.status === 409 && r.body?.code === 'COMB_CONFIRM' && r.body.confirm?.word === 'DO', r.body);
r = await owner.api('POST', `/connections/${id}/query`, { sql: "do $$ begin perform 1; end $$", confirm: 'DO' });
check('DO runs once confirmed', r.status === 200, r.body);

// ── Four eyes: the creator of a service identity cannot approve what it submits ──
r = await owner.api('PATCH', `/connections/${id}`, { requireApproval: true });
check('approvals turned on for the demo connection', r.status === 200, r.body);
try {
  r = await admin.api('POST', '/team/service', { name: 'svc_' + run, scopes: ['read', 'write'], expiresDays: 30 });
  check('admin creates a service identity', r.status === 200 && !!r.body.token, r.body);
  const svc = admin.bearer(r.body.token);
  const svcId = r.body.userId;
  r = await admin.api('PUT', '/team/access', { userId: svcId, connectionId: id, level: 'write' });
  check('admin grants it write', r.status === 200, r.body);
  r = await svc.api('POST', `/connections/${id}/query`, { sql: 'update users set plan = plan where id = 1' });
  const ap = r.body?.approvalId;
  check('its write becomes an approval request', r.status === 200 && !!ap, r.body);
  r = await admin.api('POST', `/approvals/${ap}/approve`, {});
  check('the admin who created the identity cannot approve it', r.status === 403 && /service identity you created/.test(r.body?.error ?? ''), r.body);
  // A second admin who makes a token for that identity holds a credential for it too.
  const admin2 = await member('Admin', 'b');
  r = await admin2.api('POST', '/security/tokens', { name: 'second_' + run, scopes: ['read', 'write'], expiresDays: 30, user: svcId });
  check('another admin makes a token for the identity', r.status === 200 && !!r.body.token, r.body);
  r = await admin2.api('POST', `/approvals/${ap}/approve`, {});
  check('and then cannot approve its requests either', r.status === 403 && /made a token for/.test(r.body?.error ?? ''), r.body);
  r = await owner.api('POST', `/approvals/${ap}/approve`, {});
  check('someone else can', r.status === 200, r.body);
} finally {
  r = await owner.api('PATCH', `/connections/${id}`, { requireApproval: false });
  check('approvals turned off again', r.status === 200, r.body);
}

// ── Per-account throttle (last: it holds the test address for a while) ──────
const victim = `nobody.${run}@acme.test`;
const anon = client();
let last;
for (let i = 0; i < 5; i++) last = await anon.api('POST', '/auth/login', { email: victim, password: 'wrong wrong wrong' });
check('failed sign-ins answer 401', last.status === 401, last.body);
r = await anon.api('POST', '/auth/login', { email: victim, password: 'wrong wrong wrong' });
check('the sixth attempt on the same account is held (429)', r.status === 429 && /Too many failed attempts/.test(r.body?.error ?? ''), r.body);
r = await anon.api('POST', '/auth/login', { email: victim.toUpperCase(), password: 'wrong wrong wrong' });
check('changing the case of the address does not help', r.status === 429, r.body);
