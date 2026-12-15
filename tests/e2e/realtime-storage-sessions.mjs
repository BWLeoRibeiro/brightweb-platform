import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const infra = createRequire(new URL('../../packages/infra/package.json', import.meta.url));

export async function checkRealtimeStorage({ url, anonKey, serviceKey }, createClient = infra('@supabase/supabase-js').createClient) {
  assert(['127.0.0.1', 'localhost'].includes(new URL(url).hostname));
  const client = (key = anonKey) => createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const admin = client(serviceKey);
  const required = ({ data, error }) => {
    assert(!error, 'Local fixture operation must succeed');
    return data;
  };
  async function staff() {
    const credentials = { email: `${randomUUID()}@example.invalid`, password: randomUUID() };
    const { user } = required(await admin.auth.admin.createUser({ ...credentials, email_confirm: true }));
    const profile = required(await admin.from('profiles').select('id').eq('user_id', user.id).single());
    required(await admin.from('user_role_assignments').upsert({ profile_id: profile.id, role_code: 'staff' }, { onConflict: 'profile_id' }));
    return {
      id: user.id,
      async login() {
        const c = client();
        const { session } = required(await c.auth.signInWithPassword(credentials));
        return { c, token: session.access_token };
      },
    };
  }

  const owner = await staff(), control = await (await staff()).login();
  const first = await owner.login(), second = await owner.login();
  const bucket = c => c.storage.from('synthetic');
  if (!required(await admin.storage.listBuckets()).some(b => b.name === 'synthetic')) {
    required(await admin.storage.createBucket('synthetic', { public: false }));
  }
  const path = `${owner.id}/private.txt`;
  required(await bucket(first.c).upload(path, 'fixture'));
  const checkStorage = async ({ c }, allowed) => {
    const read = await bucket(c).download(path);
    assert.equal(!read.error, allowed, 'private download');
    if (allowed) assert.equal(await read.data.text(), 'fixture');
    const write = await bucket(c).upload(`${owner.id}/${randomUUID()}.txt`, 'fixture');
    assert.equal(!write.error, allowed, 'private upload');
    const sign = await bucket(c).createSignedUrl(path, 30);
    assert.equal(!sign.error, allowed, 'signed URL creation');
  };

  const subscribers = new Set();
  async function subscribe({ c, token }) {
    subscribers.add(c);
    await c.realtime.setAuth(token);
    const seen = new Set(), waiting = new Map();
    const channel = c.channel(randomUUID()).on('postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'app_activity_events' },
      event => {
        seen.add(event.new.id);
        waiting.get(event.new.id)?.();
      });
    await new Promise((resolve, reject) => {
      channel.subscribe(status => {
        if (status === 'SUBSCRIBED') resolve();
        if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) reject(new Error(status));
      });
    });
    return {
      seen,
      wait(id, timeout) {
        if (seen.has(id)) return Promise.resolve(true);
        return new Promise(resolve => {
          const timer = setTimeout(() => { waiting.delete(id); resolve(false); }, timeout);
          waiting.set(id, () => { clearTimeout(timer); waiting.delete(id); resolve(true); });
        });
      },
    };
  }
  const denied = [];
  async function activity(live, revoked = [], synchronizing = false) {
    const deadline = Date.now() + 15000;
    do {
      const id = randomUUID();
      required(await admin.from('app_activity_events').insert({
        id, domain: 'crm', event_type: 'synthetic', entity_table: 'synthetic', summary: 'Synthetic',
      }));
      for (const feed of revoked) denied.push({ feed, id });
      const received = await Promise.all(live.map(feed => feed.wait(id, synchronizing ? 750 : 10000)));
      if (received.every(Boolean)) return;
    } while (synchronizing && Date.now() < deadline);
    assert.fail('Missing live activity event');
  }

  try {
    const healthy = await subscribe(control);
    const a = await subscribe(first), b = await subscribe(second);
    await activity([a, b, healthy], [], true);
    await checkStorage(first, true);
    await checkStorage(control, false);

    // Revoke remotely so the old SDK and open socket retain the original token.
    required(await admin.auth.admin.signOut(first.token, 'local'));
    await checkStorage(first, false);
    await checkStorage(second, true);
    const rejoined = await subscribe(first);
    await activity([b, healthy], [a, rejoined]);

    required(await admin.auth.admin.signOut(second.token, 'global'));
    await checkStorage(second, false);
    await activity([healthy], [a, b, rejoined]);

    const third = await owner.login(), beforeBan = await subscribe(third);
    await activity([beforeBan, healthy], [], true);
    required(await admin.auth.admin.updateUserById(owner.id, { ban_duration: '24h' }));
    await checkStorage(third, false);
    await activity([healthy], [beforeBan]);
    required(await admin.auth.admin.updateUserById(owner.id, { ban_duration: 'none' }));
    await checkStorage(third, false);
    const recovered = await owner.login();
    await checkStorage(recovered, true);
    await activity([healthy, await subscribe(recovered)], [a, b, rejoined, beforeBan], true);
    // A later marker on the same ordered streams distinguishes denial from
    // delayed delivery or a disconnected socket.
    for (const device of [first, second, third]) await device.c.realtime.setAuth(recovered.token);
    await activity([healthy, a, b, rejoined, beforeBan], [], true);
    for (const { feed, id } of denied) assert(!feed.seen.has(id), 'Revoked session received activity');
  } finally {
    await Promise.all([...subscribers].map(c => c.removeAllChannels()));
  }
}
