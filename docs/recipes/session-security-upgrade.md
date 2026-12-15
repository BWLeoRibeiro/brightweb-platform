# Upgrade session security one project at a time

Each client owns and pays for its Supabase project and recovery arrangements. Use a separate approval, maintenance window, recovery point and validation record for each project. Keep identifiers, evidence and configuration in the client's private records. An app upgrade alone does not install database protections.

## Before scheduling a project

- Confirm the owner, authorized operator, recovery access independent of app login, acceptable downtime and acceptable data loss. Verify a recent restorable database backup and separate Storage object recovery. Rehearse restore in isolation. Stop if recovery is unproven.
- Compare the applied migration ledger with the generated upgrade plan. Review the exact app versions and all pending SQL. Check PostgreSQL and Auth schema compatibility, trigger privileges, Storage availability and RLS on both Storage objects and activity events. Keep the helper schema outside exposed API schemas.
- Inspect effective PostgREST configuration including environment, files, pre-config functions and database and role overrides. Require evidence that no other pre-request hook is active. SQL cannot see every source. If a hook exists, stop and separately review a composed hook that preserves both checks. Verify both denial paths before approval.
- Review custom roles, external identity issuers and machine integrations. Authenticated requests require a Supabase session belonging to the caller. Inventory custom policies, triggers and schema names. Resolve collisions separately. Never drop customer rules to make installation pass.
- Rehearse the upgrade and rollback against an isolated representative project with synthetic accounts. Confirm the application handles rejected sessions. Schedule short-lived signed links in advance where needed. Existing signed links can remain usable until expiry. Public objects remain public.

## Sequence and acceptance

1. After release and deployment approval, stage compatible Auth, shell and infrastructure packages first. Pause sign-ins and writes during the database change. Confirm the recovery point and record the previous hook, policies and app version privately.
2. Apply pending migrations in ledger order once. Core installs the session guard and ban triggers, removes sessions of currently banned users, adds restrictive policies, then optimizes the packaged activity policy. Verify the effective PostgREST configuration after reload. Stop on any partial application.
3. With two devices and a separate control account, verify login, refresh, normal reads and writes, staff visibility and denied cross-user access. Check local logout on one device and global logout on both. Reuse stale credentials only inside the isolated test harness. Expect Data API denial, failed refresh, no new activity on existing or rejoined channels, and denied private downloads, uploads and signed-link creation. Verify control traffic continues.
4. Ban and unban a disposable account. Old sessions must stay invalid. Verify fresh login, tab sign-out, new activity and private file access. Check anonymous flows, service jobs, custom restrictions and query latency against baseline.
5. Resume traffic only after acceptance. Start with one approved project. Monitor login errors, unauthorized responses, storage failures and event delivery through the agreed observation window. Get owner acceptance before advancing to another project.

## If validation fails

Keep affected traffic paused and halt subsequent projects. Record which migrations committed. Prefer a reviewed forward fix. If rollback is necessary, first contain access that would lose revocation enforcement. Restore the prior hook and reload PostgREST, restore the prior activity policy, then remove only upgrade-owned policies, triggers and helpers in dependency order through a reviewed compensating migration. Restore the compatible app version and repeat acceptance checks. Never use a cascading schema drop or edit migration history to force a retry.

Deleted sessions cannot be restored by reverting code. Require fresh authentication. Reserve full restore for an owner-approved recovery incident, reconcile intervening writes and files, and invalidate any resurrected sessions before reopening access.
