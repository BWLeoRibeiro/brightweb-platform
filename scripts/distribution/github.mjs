// Minimal GitHub REST client for dispatching and observing client upgrade workflows.
// The token is only ever placed in the Authorization header; it is never logged or
// included in error messages.
import { REPOSITORY_RE, WORKFLOW_RE } from "./registry.mjs";

function assertRepository(repository) {
  if (typeof repository !== "string" || !REPOSITORY_RE.test(repository)) throw new Error(`Invalid repository ${JSON.stringify(repository)}`);
  return repository.split("/").map(encodeURIComponent).join("/");
}

function assertWorkflow(workflow) {
  if (typeof workflow !== "string" || !WORKFLOW_RE.test(workflow)) throw new Error(`Invalid workflow ${JSON.stringify(workflow)}`);
  return encodeURIComponent(workflow);
}

const pickRun = (r) => ({
  id: r.id,
  display_title: r.display_title,
  status: r.status,
  conclusion: r.conclusion,
  html_url: r.html_url,
  created_at: r.created_at,
});

export function createGitHubClient({ token, fetchImpl = globalThis.fetch, apiUrl = "https://api.github.com" }) {
  if (typeof token !== "string" || token.trim() === "") throw new Error("A GitHub token is required");
  const base = apiUrl.replace(/\/+$/, "");
  const redact = (text) => String(text).split(token).join("***");

  async function request(method, path, { body, expect }) {
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "brightweb-distribution",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      throw new Error(redact(`GitHub ${method} ${path} failed: ${error.message}`));
    }
    if (!expect.includes(response.status)) {
      let message = "";
      try {
        message = (await response.json())?.message ?? "";
      } catch {}
      const error = new Error(redact(`GitHub ${method} ${path} failed: HTTP ${response.status}${message ? ` ${String(message).slice(0, 200)}` : ""}`));
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }

  return {
    async dispatchWorkflow({ repository, workflow, ref, inputs }) {
      const path = `/repos/${assertRepository(repository)}/actions/workflows/${assertWorkflow(workflow)}/dispatches`;
      await request("POST", path, { body: { ref, inputs }, expect: [204, 200] });
    },
    async listWorkflowRuns({ repository, workflow, createdAfter }) {
      const created = encodeURIComponent(`>=${toDate(createdAfter).toISOString()}`);
      const path = `/repos/${assertRepository(repository)}/actions/workflows/${assertWorkflow(workflow)}/runs?event=workflow_dispatch&created=${created}&per_page=50`;
      const json = await request("GET", path, { expect: [200] });
      return (json?.workflow_runs ?? []).map(pickRun);
    },
    async getWorkflowRun({ repository, runId }) {
      if (!Number.isSafeInteger(Number(runId))) throw new Error(`Invalid run id ${JSON.stringify(runId)}`);
      return pickRun(await request("GET", `/repos/${assertRepository(repository)}/actions/runs/${Number(runId)}`, { expect: [200] }));
    },
  };
}

const toDate = (value) => (value instanceof Date ? value : new Date(value));
