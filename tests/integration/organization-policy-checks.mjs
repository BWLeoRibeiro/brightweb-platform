import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

// Run after the Core, Admin and Orgs histories (including
// 20261214124000_organization_staff_policy_initplan.sql) are applied.
export async function checkOrganizationPolicy({db, connect, check}) {
  async function identity(role) {
    const user = randomUUID();
    await db.query('INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,now())', [user, `${user}@example.invalid`]);
    const profile = (await db.query('SELECT id::text FROM profiles WHERE user_id=$1', [user])).rows[0].id;
    await setRole(profile, role);
    const client = await connect('authenticated');
    await client.query("SELECT set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','authenticated',false),set_config('request.jwt.claims',$2,false)", [user, JSON.stringify({sub: user, role: 'authenticated'})]);
    return {profile, client};
  }
  const setRole = (profile, role) => db.query('INSERT INTO user_role_assignments(profile_id,role_code) VALUES($1,$2) ON CONFLICT(profile_id) DO UPDATE SET role_code=excluded.role_code', [profile, role]);
  const fixture = async name => {
    const id = randomUUID();
    await db.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [id, name]);
    return id;
  };
  const visible = async (client, id) => (await client.query('SELECT count(*)::int n FROM organizations WHERE id=$1', [id])).rows[0].n;
  const nameOf = async id => (await db.query('SELECT name FROM organizations WHERE id=$1', [id])).rows[0]?.name;

  await check('organization Staff policy keeps its scope and evaluates USING once per statement', async () => {
    const {rows} = await db.query("SELECT cmd, roles::text[] roles, permissive, qual, with_check FROM pg_policies WHERE schemaname='public' AND tablename='organizations' AND policyname='Staff manage organizations'");
    assert.equal(rows.length, 1);
    const {qual, ...scope} = rows[0];
    assert.deepEqual(scope, {cmd: 'ALL', roles: ['authenticated'], permissive: 'PERMISSIVE', with_check: 'is_staff()'});
    assert.match(qual, /^\(\s*SELECT is_staff\(\) AS is_staff\)$/);
    const staff = await identity('staff');
    const plan = (await staff.client.query('EXPLAIN (COSTS OFF) SELECT id FROM organizations')).rows.map(row => row['QUERY PLAN']).join('\n');
    assert.match(plan, /InitPlan/);
    assert.doesNotMatch(plan, /Filter: is_staff\(\)/);
  });

  await check('organization Staff policy lets staff and admins read and write organizations', async () => {
    for (const role of ['staff', 'admin']) {
      const {client} = await identity(role), existing = await fixture(`${role} existing`), created = randomUUID();
      assert.equal(await visible(client, existing), 1);
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [created, `${role} created`]);
      assert.equal(await nameOf(created), `${role} created`);
      assert.equal((await client.query('UPDATE organizations SET name=$2 WHERE id=$1', [existing, `${role} renamed`])).rowCount, 1);
      assert.equal(await nameOf(existing), `${role} renamed`);
      assert.equal((await client.query('DELETE FROM organizations WHERE id=ANY($1::uuid[])', [[existing, created]])).rowCount, 2);
      assert.equal(await nameOf(existing), undefined);
    }
  });

  await check('organization Staff policy denies clients, org admins and anonymous callers', async () => {
    const client = await identity('client'), orgAdmin = await identity('client'), id = await fixture('Denied fixture');
    await db.query("INSERT INTO organization_members(organization_id,profile_id,role) VALUES($1,$2,'admin')", [id, orgAdmin.profile]);
    const anon = await connect('anon');
    for (const caller of [client.client, orgAdmin.client, anon]) {
      assert.equal(await visible(caller, id), 0);
      assert.equal((await caller.query("UPDATE organizations SET name='changed' WHERE id=$1", [id])).rowCount, 0);
      assert.equal((await caller.query('DELETE FROM organizations WHERE id=$1', [id])).rowCount, 0);
      await assert.rejects(caller.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [randomUUID(), 'denied']), error => error.code === '42501');
    }
    assert.equal(await nameOf(id), 'Denied fixture');
  });

  await check('organization Staff policy honors revocation on the next statement', async () => {
    const staff = await identity('staff'), id = await fixture('Revocation fixture');
    assert.equal(await visible(staff.client, id), 1);
    await setRole(staff.profile, 'client');
    assert.equal(await visible(staff.client, id), 0);
    assert.equal((await staff.client.query("UPDATE organizations SET name='changed' WHERE id=$1", [id])).rowCount, 0);
    await assert.rejects(staff.client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [randomUUID(), 'revoked']), error => error.code === '42501');
    await setRole(staff.profile, 'staff');
    assert.equal(await visible(staff.client, id), 1);
    // A revocation committed while the caller's READ COMMITTED transaction is open applies to its next statement.
    await staff.client.query('BEGIN');
    try {
      assert.equal(await visible(staff.client, id), 1);
      await setRole(staff.profile, 'client');
      assert.equal(await visible(staff.client, id), 0);
      assert.equal((await staff.client.query('DELETE FROM organizations WHERE id=$1', [id])).rowCount, 0);
    } finally {
      await staff.client.query('ROLLBACK');
    }
    assert.equal(await nameOf(id), 'Revocation fixture');
  });
}
