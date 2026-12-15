// Deterministic synthetic tenant. Every id is md5-derived and every random value
// comes from setseed(), so the same scale always yields identical rows.
// Triggers are skipped (session_replication_role=replica): the dashboards read
// tables and views only, and no read path depends on trigger-maintained rows.
import { createHash } from "node:crypto";
import { psql } from "./stack.mjs";

export const ANCHOR_DATE = "2026-12-14"; // Fixed "today" for data and for `now`.
export const BENCH_NOW = new Date(`${ANCHOR_DATE}T12:00:00.000Z`);

export function seedSize(scale = 1) {
  const n = (value) => Math.max(1, Math.round(value * scale));
  return {
    profiles: n(60),
    organizations: n(800),
    // Keep comparisons within the legacy report's 5,000-contact limit.
    contacts: Math.min(5000, n(4500)),
    crmEvents: n(3000),
    otherEvents: n(20000),
    projects: n(300),
    milestonesPerProject: 6,
    tasks: n(15000),
  };
}

export const uuidSql = (kind, expr) => `md5('${kind}:' || (${expr}))::uuid`;
export const uuidOf = (kind, index) => {
  const hex = createHash("md5").update(`${kind}:${index}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

export async function seed(container, scale = 1, { role = "admin" } = {}) {
  const s = seedSize(scale);
  const anchor = `'${ANCHOR_DATE}'::date`;
  const pick = (array) => `(ARRAY[${array.map((v) => v === null ? "NULL" : `'${v}'`).join(",")}])[1 + floor(random() * ${array.length})::int]`;
  await psql(container, `
SET session_replication_role = replica;
SELECT setseed(0.42);
BEGIN;
INSERT INTO public.profiles (id, email, first_name, last_name, created_at, updated_at)
SELECT ${uuidSql("profile", "i")}, 'staff' || i || '@bench.invalid',
  ${pick(["Ana", "Bruno", "Carla", "Diogo", "Eva", "Filipe", "Graça", "Hugo"])},
  CASE WHEN i % 7 = 0 THEN NULL ELSE ${pick(["Silva", "Santos", "Costa", "Ferreira", "Pereira", "Oliveira"])} END,
  ${anchor} - (i || ' days')::interval, ${anchor} - (i || ' hours')::interval
FROM generate_series(0, ${s.profiles - 1}) i;

INSERT INTO public.organizations (id, name, industry, website_url, created_at)
SELECT ${uuidSql("org", "i")}, 'Org ' || lpad(i::text, 5, '0') || ' ' || ${pick(["Lda", "SA", "Group", "Labs"])},
  ${pick(["software", "retail", "health", "energy", null])},
  CASE WHEN random() < 0.6 THEN 'https://org' || i || '.example' END,
  ${anchor} - ((i % 900) || ' days')::interval
FROM generate_series(0, ${s.organizations - 1}) i;

INSERT INTO public.crm_contacts (id, organization_id, owner_id, first_name, last_name, email, phone, status, source, created_at, updated_at)
SELECT ${uuidSql("contact", "i")},
  CASE WHEN random() < 0.7 THEN ${uuidSql("org", `floor(power(random(), 1.6) * ${s.organizations})::int`)} END,
  CASE WHEN random() < 0.85 THEN ${uuidSql("profile", `floor(random() * ${s.profiles})::int`)} END,
  ${pick(["João", "Maria", "Pedro", "Rita", "Tiago", "Inês", null])},
  ${pick(["Almeida", "Rocha", "Gomes", "Lopes", null])},
  'contact' || i || '@bench.invalid', NULL,
  ${pick(["lead", "lead", "lead", "qualified", "qualified", "proposal", "won", "lost"])},
  ${pick(["website", "referral", "LinkedIn", "event", "cold_outreach", " ", null])},
  ${anchor} - ((i % 700) || ' days')::interval, ${anchor} - ((i % 90) || ' days')::interval
FROM generate_series(0, ${s.contacts - 1}) i;

INSERT INTO public.crm_contact_organizations (contact_id, organization_id)
SELECT id, organization_id FROM public.crm_contacts WHERE organization_id IS NOT NULL
ON CONFLICT DO NOTHING;

INSERT INTO public.app_activity_events (id, created_at, domain, event_type, entity_table, entity_id, actor_profile_id, summary, payload)
SELECT ${uuidSql("crm-event", "i")}, ${anchor} - (i * 37 || ' minutes')::interval - (i || ' microseconds')::interval,
  'crm', 'crm_contact_status_changed', 'crm_contacts', ${uuidSql("contact", `i % ${s.contacts}`)},
  CASE WHEN i % 9 = 0 THEN NULL ELSE ${uuidSql("profile", `i % ${s.profiles}`)} END,
  'Contact status changed',
  jsonb_build_object('contact_name', 'Contact ' || i, 'reason', CASE WHEN i % 3 = 0 THEN 'Follow-up ' || i END,
    'changes', jsonb_build_object('status', jsonb_build_object('from', ${pick(["lead", "qualified", "proposal"])}, 'to', ${pick(["qualified", "proposal", "won", "lost"])})))
FROM generate_series(0, ${s.crmEvents - 1}) i;

INSERT INTO public.app_activity_events (id, created_at, domain, event_type, entity_table, entity_id, actor_profile_id, summary, payload)
SELECT ${uuidSql("other-event", "i")}, ${anchor} - (i * 11 || ' minutes')::interval,
  ${pick(["projects", "crm", "admin"])}, ${pick(["project_task_updated", "crm_contact_created", "crm_contact_deleted", "role_changed"])},
  'project_tasks', NULL, ${uuidSql("profile", `i % ${s.profiles}`)}, 'Other activity', '{}'::jsonb
FROM generate_series(0, ${s.otherEvents - 1}) i;

INSERT INTO public.projects (id, organization_id, name, code, status, health, owner_profile_id, target_date, start_date, created_at, updated_at)
SELECT ${uuidSql("project", "i")}, ${uuidSql("org", `i % ${s.organizations}`)}, 'Project ' || lpad(i::text, 4, '0'),
  CASE WHEN i % 5 = 0 THEN NULL ELSE 'P' || i END,
  ${pick(["planned", "active", "active", "active", "paused", "blocked", "completed", "canceled"])},
  ${pick(["on_track", "on_track", "at_risk", "off_track"])},
  CASE WHEN random() < 0.85 THEN ${uuidSql("profile", `floor(random() * ${s.profiles})::int`)} END,
  ${anchor} + (floor(random() * 240)::int - 60),
  ${anchor} - 400,
  ${anchor} - (i || ' days')::interval, ${anchor} - ((i % 30) || ' days')::interval
FROM generate_series(0, ${s.projects - 1}) i;

INSERT INTO public.project_milestones (id, project_id, title, status, target_date, position, created_at, updated_at)
SELECT ${uuidSql("milestone", `p || '-' || k`)}, ${uuidSql("project", "p")}, 'Milestone ' || k || ' of ' || p,
  ${pick(["pending", "in_progress", "achieved", "delayed"])},
  ${anchor} + (floor(random() * 120)::int - 30) + k, k,
  ${anchor} - 200, ${anchor} - (k || ' days')::interval
FROM generate_series(0, ${s.projects - 1}) p, generate_series(0, ${s.milestonesPerProject - 1}) k;

INSERT INTO public.project_tasks (id, project_id, milestone_id, title, status, priority, assignee_profile_id, reporter_profile_id, due_date, position, blocked_reason, created_at, updated_at)
SELECT id, project_id, milestone_id, title, status, priority, assignee, reporter, due, position,
  CASE WHEN status = 'blocked' THEN 'Waiting on dependency ' || position END, created_at, updated_at
FROM (
  SELECT ${uuidSql("task", "i")} AS id,
    ${uuidSql("project", `(i % ${s.projects})`)} AS project_id,
    CASE WHEN random() < 0.5 THEN ${uuidSql("milestone", `(i % ${s.projects}) || '-' || floor(random() * ${s.milestonesPerProject})::int`)} END AS milestone_id,
    'Task ' || i AS title,
    ${pick(["done", "done", "done", "done", "todo", "todo", "todo", "in_progress", "in_progress", "blocked"])} AS status,
    ${pick(["low", "medium", "medium", "high", "urgent"])} AS priority,
    CASE WHEN random() < 0.95 THEN ${uuidSql("profile", `floor(power(random(), 2) * ${s.profiles})::int`)} END AS assignee,
    ${uuidSql("profile", `i % ${s.profiles}`)} AS reporter,
    CASE WHEN random() < 0.85 THEN ${anchor} + (floor(random() * 120)::int - 60) END AS due,
    i AS position,
    ${anchor} - 300 AS created_at,
    ${anchor}::timestamptz - (floor(random() * 2000000)::int || ' seconds')::interval - (i || ' microseconds')::interval AS updated_at
  FROM generate_series(0, ${s.tasks - 1}) i
) t;
-- The signed-in staff member the dashboards run as (profile 0, most assigned tasks).
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (${uuidSql("user", "0")}, 'staff0@bench.invalid', ${anchor});
UPDATE public.profiles SET user_id = ${uuidSql("user", "0")} WHERE id = ${uuidSql("profile", "0")};
INSERT INTO public.user_role_assignments (profile_id, role_code) VALUES (${uuidSql("profile", "0")}, '${role === "staff" ? "staff" : "admin"}');
-- As staff, profile 0 is on the team of every third project (RLS scopes to these).
INSERT INTO public.project_members (project_id, profile_id)
SELECT ${uuidSql("project", "p")}, ${uuidSql("profile", "0")} FROM generate_series(0, ${s.projects - 1}, 3) p;
COMMIT;
SET session_replication_role = origin;
ANALYZE;
`);
  return s;
}
