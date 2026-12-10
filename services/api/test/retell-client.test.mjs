import test from 'node:test';
import assert from 'node:assert/strict';
import { createRetellClient, createHealthProbe } from '../lib/retell.mjs';

function stubFetch(json) {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    return { ok: true, status: 201, headers: { get: () => null }, text: async () => JSON.stringify(json) };
  };
  return { seen, fetchImpl };
}

// Retell switched off POST /v2/create-web-call on 2026-10-18 ("Deprecated API usage is no longer supported").
test('createWebCall posts the same body to /v3/create-web-call', async () => {
  const { seen, fetchImpl } = stubFetch({ call_id: 'call_1', access_token: 'tok', transport: 'livekit' });
  const client = createRetellClient({ apiKey: 'k', fetchImpl });
  const body = { agent_id: 'agent_voice', metadata: { locale: 'en' }, retell_llm_dynamic_variables: { locale: 'en' } };
  const res = await client.createWebCall(body);
  assert.equal(seen.length, 1);
  assert.equal(new URL(seen[0].url).pathname, '/v3/create-web-call');
  assert.equal(seen[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(seen[0].init.body), body);
  assert.equal(res.access_token, 'tok');
});

// Retell switched off GET /list-agents ("Legacy agent list endpoints"); every call to it answers 400, so a ping on it
// made `/health` say `retell: "error"` while Retell worked.
for (const name of ['listAgents', 'ping']) {
  test(`${name} uses POST /v2/list-agents, not the retired GET /list-agents`, async () => {
    const { seen, fetchImpl } = stubFetch({ items: [], has_more: false });
    await createRetellClient({ apiKey: 'k', fetchImpl })[name]();
    assert.equal(seen.length, 1);
    assert.equal(new URL(seen[0].url).pathname, '/v2/list-agents');
    assert.equal(seen[0].init.method, 'POST');
    assert.equal(typeof JSON.parse(seen[0].init.body), 'object');
  });
}

test('the health probe still says error when Retell refuses the call', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, headers: { get: () => null }, text: async () => '{"message":"bad key"}' });
  assert.equal(await createHealthProbe(createRetellClient({ apiKey: 'k', fetchImpl }))(), 'error');
});

test('the health probe says ok when Retell answers the agent list', async () => {
  const { fetchImpl } = stubFetch({ items: [] });
  assert.equal(await createHealthProbe(createRetellClient({ apiKey: 'k', fetchImpl }))(), 'ok');
});
