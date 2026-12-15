import assert from 'node:assert/strict';
import test from 'node:test';
import { getCrmReportData } from '../packages/module-crm/src/data.ts';

function rpcClient(result: { data?: unknown; error?: { code?: string; message: string } | null }) {
  const tables: string[] = [];
  const rpcCalls: string[] = [];
  const empty: any = new Proxy({}, { get(_target, key) {
    if (key === 'then') return (resolve: any) => resolve({ data: [], error: null, count: 0 });
    return () => empty;
  } });
  return { tables, rpcCalls, rpc: async (name: string) => { rpcCalls.push(name); return { data: result.data ?? null, error: result.error ?? null }; }, from(table: string) { tables.push(table); return empty; } } as any;
}

const aggregates = {
  total_contacts: 7000,
  contacts_with_organization: 6000,
  by_status: [{ status: 'lead', count: 3000 }, { status: 'won', count: 2500 }, { status: 'lost', count: 500 }, { status: 'proposal', count: 1000 }],
  by_source: [{ source: 'website', count: 3000 }, { source: ' Website ', count: 1000 }, { source: null, count: 2000 }, { source: '', count: 500 }, { source: 'referral_partner', count: 500 }],
  by_owner: [
    { owner_id: 'owner-1', count: 4000, profile: { first_name: 'Ana', last_name: 'Silva', email: 'ana@example.test' } },
    { owner_id: null, count: 2000, profile: null },
    { owner_id: 'owner-2', count: 1000, profile: null },
  ],
  total_organizations: 9,
  organizations_with_contacts: 7,
  top_organization_candidates: Array.from({ length: 7 }, (_, index) => ({ id: `org-${index}`, name: ['Zeta', 'Árvore', 'beta', 'Alfa', 'Gama', 'Delta', 'Ómega'][index], industry: null, website_url: null, contact_count: index < 5 ? 1000 : 500 })),
};

test('CRM report uses the aggregate RPC without transferring contact or organization rows', async () => {
  const client = rpcClient({ data: aggregates });
  const report = await getCrmReportData(client);
  assert.deepEqual(client.rpcCalls, ['get_crm_report_aggregates']);
  assert.ok(!client.tables.includes('crm_contacts') && !client.tables.includes('organizations') && !client.tables.includes('profiles'));
  assert.deepEqual(report.summary, {
    totalContacts: 7000, qualifiedContacts: 3500, qualificationRate: 50, wonContacts: 2500, lostContacts: 500,
    closedDeals: 3000, winRate: 83, contactsWithOrganization: 6000, organizationCoverage: 86,
  });
  assert.deepEqual(report.byStatus.map((row) => row.count), [3000, 0, 1000, 2500, 500]);
  assert.deepEqual(report.bySource.map((row) => [row.source, row.count]), [['website', 4000], ['manual', 2500], ['referral_partner', 500]]);
  assert.deepEqual(report.byOwner.map((row) => [row.ownerId, row.label, row.count]), [['owner-1', 'Ana Silva', 4000], [null, 'Sem responsável', 2000], ['owner-2', 'Responsável desconhecido', 1000]]);
  assert.deepEqual(report.organizationCoverage.topOrganizations.map((row) => row.name), ['Alfa', 'Árvore', 'beta', 'Gama', 'Zeta', 'Delta']);
  assert.equal(report.organizationCoverage.organizationsWithoutContacts, 2);
});

test('CRM report falls back to row reads only when the aggregate RPC is missing', async () => {
  for (const code of ['PGRST202', '42883']) {
    const client = rpcClient({ error: { code, message: 'function public.get_crm_report_aggregates() does not exist' } });
    assert.equal((await getCrmReportData(client)).summary.totalContacts, 0);
    assert.ok(client.tables.includes('crm_contacts') && client.tables.includes('organizations'));
  }
  const broken = rpcClient({ error: { code: '42883', message: 'function internal_helper() does not exist' } });
  await assert.rejects(getCrmReportData(broken), /internal_helper/);
  assert.ok(!broken.tables.includes('crm_contacts'));
  const denied = rpcClient({ error: { code: '42501', message: 'permission denied for function get_crm_report_aggregates' } });
  await assert.rejects(getCrmReportData(denied), /permission denied/);
  assert.ok(!denied.tables.includes('crm_contacts'), 'other RPC errors never fall back to row reads');
});
