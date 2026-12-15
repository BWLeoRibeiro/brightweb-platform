import assert from "node:assert/strict";
import test from "node:test";

import { getTasksDashboardData } from "../packages/module-projects/src/dashboard.ts";

const now = new Date("2026-07-24T12:00:00.000Z");

function row(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    project_id: "project-1",
    milestone_id: null,
    title: `Task ${id}`,
    status: "todo",
    priority: "medium",
    due_date: "2026-07-24",
    blocked_reason: null,
    updated_at: "2026-07-20T10:00:00+00:00",
    projects: { name: "Platform", code: "BW-1" },
    ...overrides,
  };
}

function client(response: { data: unknown; error: unknown }) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  let tableReads = 0;
  const supabase = {
    async rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      return response;
    },
    from() {
      tableReads += 1;
      throw new Error("table reads are only for databases without the RPC");
    },
  };
  return { supabase: supabase as never, calls, tableReads: () => tableReads };
}

test("tasks dashboard reads counts, page and attention in one RPC call", async () => {
  const { supabase, calls, tableReads } = client({
    data: {
      total: 120,
      due_this_week: 4,
      overdue: 2,
      blocked: 1,
      attention_total: 7,
      tasks: [row("a"), row("b", { projects: null })],
      attention_tasks: [
        row("soon", { due_date: "2026-07-27", priority: "urgent" }),
        row("blocked", { status: "blocked", due_date: null, priority: "low", blocked_reason: "Waiting" }),
      ],
    },
    error: null,
  });

  const result = await getTasksDashboardData(supabase, "profile-1", now, { page: 3, pageSize: 25 });

  assert.equal(tableReads(), 0);
  assert.deepEqual(calls, [{
    fn: "get_tasks_dashboard",
    args: { p_today: "2026-07-24", p_next_7_days: "2026-07-31", p_profile_id: "profile-1", p_limit: 25, p_offset: 50 },
  }]);
  assert.deepEqual(result.kpis, { total: 120, dueThisWeek: 4, overdue: 2, blocked: 1 });
  assert.deepEqual(result.pagination, { page: 3, pageSize: 25, hasMore: true });
  assert.deepEqual(result.tasks.map((task) => [task.id, task.projectName, task.projectCode]), [
    ["a", "Platform", "BW-1"],
    ["b", "Projeto", null],
  ]);
  assert.equal(result.attention.total, 7);
  assert.deepEqual(result.attention.tasks.map((task) => task.id), ["blocked", "soon"]);
  assert.equal(result.attention.tasks[0]?.blockedReason, "Waiting");
  assert.equal(result.generatedAt, now.toISOString());
});

test("tasks dashboard clamps paging and omits profile scope for unscoped callers", async () => {
  const empty = { total: 0, due_this_week: 0, overdue: 0, blocked: 0, attention_total: 0, tasks: [], attention_tasks: [] };
  const { supabase, calls } = client({ data: empty, error: null });

  const result = await getTasksDashboardData(supabase, undefined, now, { page: 0, pageSize: 500 });

  assert.deepEqual(calls[0]?.args, { p_today: "2026-07-24", p_next_7_days: "2026-07-31", p_profile_id: null, p_limit: 100, p_offset: 0 });
  assert.deepEqual(result.pagination, { page: 1, pageSize: 100, hasMore: false });
  assert.deepEqual(result.tasks, []);
});

test("tasks dashboard surfaces RPC errors instead of falling back", async () => {
  for (const error of [
    { code: "42501", message: "permission denied for function get_tasks_dashboard" },
    { code: "22023", message: "Invalid tasks dashboard window" },
    { code: "PGRST202", message: "Could not find the function public.other_function" },
  ]) {
    const { supabase, tableReads } = client({ data: null, error });
    await assert.rejects(getTasksDashboardData(supabase, "profile-1", now), { message: error.message });
    assert.equal(tableReads(), 0);
  }
});

test("tasks dashboard falls back to table queries only when the RPC is missing", async () => {
  for (const code of ["PGRST202", "42883"]) {
    const { supabase, tableReads } = client({
      data: null,
      error: { code, message: "function public.get_tasks_dashboard(date, date, uuid, integer, integer) does not exist" },
    });
    await assert.rejects(getTasksDashboardData(supabase, "profile-1", now), /only for databases without the RPC/);
    assert.ok(tableReads() > 0);
  }
});
