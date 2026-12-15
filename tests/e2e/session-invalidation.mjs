import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Only the disposable consumer backend supplies the URL and admin operations.
// User traffic must use the public key so service credentials cannot mask RLS.
export async function checkSessionInvalidation({ url, anonKey, request }) {
  assert(['127.0.0.1', 'localhost'].includes(new URL(url).hostname));
  const credentials = { email: `${randomUUID()}@example.invalid`, password: randomUUID() };
  const account = await request('/auth/v1/admin/users', {
    method: 'POST', body: { ...credentials, email_confirm: true },
  });
  const ban = duration => request(`/auth/v1/admin/users/${account.id}`, {
    method: 'PUT', body: { ban_duration: duration },
  });
  const call = (path, session, body) => fetch(url + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      apikey: anonKey,
      'Content-Type': 'application/json',
      ...(session && { Authorization: `Bearer ${session.access_token}` }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const login = () => call('/auth/v1/token?grant_type=password', null, credentials);
  const refresh = session => call('/auth/v1/token?grant_type=refresh_token', null, { refresh_token: session.refresh_token });
  const sessionFrom = async response => {
    assert.equal(response.status, 200);
    const session = await response.json();
    assert(session.access_token && session.refresh_token);
    return session;
  };
  const profile = session => call(`/rest/v1/profiles?select=id&user_id=eq.${account.id}`, session);
  const active = async session => {
    const response = await profile(session);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).length, 1);
  };
  const revoked = async session => {
    assert.equal((await profile(session)).status, 401, 'Revoked access token must fail before table access');
    assert.equal((await refresh(session)).status, 400, 'Revoked session cannot refresh');
  };
  const logout = async (session, scope) => {
    assert.equal((await call(`/auth/v1/logout?scope=${scope}`, session, {})).status, 204);
  };

  const first = await sessionFrom(await login());
  const second = await sessionFrom(await login());
  await active(first);
  await logout(first, 'local');
  await revoked(first);
  await active(second);
  const rotated = await sessionFrom(await refresh(second));
  const third = await sessionFrom(await login());
  await logout(third, 'global');
  await revoked(rotated);
  await revoked(third);

  const beforeBan = await sessionFrom(await login());
  const otherDevice = await sessionFrom(await login());
  await active(beforeBan);
  await ban('24h');
  assert.equal((await login()).status, 400);
  await revoked(beforeBan);
  await ban('none');
  await revoked(beforeBan);
  await revoked(otherDevice);
  const recovered = await sessionFrom(await login());
  await active(recovered);
  await logout(recovered, 'global');
}
