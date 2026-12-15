# Client-Specific Migrations

Keep real client migrations and stack files in the private client repository. Only the local platform preview stack may be tracked in this public directory. The layout below describes client-owned stacks.

## Rule

Only place SQL here when the change:

- cannot be reused by other clients
- should not be part of a shared module
- is intentionally isolated to a single client deployment

## Expected shape

- `clients/<slug>/...`

Keep temporary smoke-test stacks outside the tracked tree.

If a client-specific migration later proves reusable, move the concept into the appropriate shared module and stop extending the client-only path.
