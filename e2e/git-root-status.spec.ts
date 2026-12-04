import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { test, expect, cliPath } from "./fixtures.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (!address || typeof address === "string") throw new Error("No allocated port");
  return address.port;
}

async function stop(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  const timeout = setTimeout(() => child.kill("SIGKILL"), 5_000);
  try { await exited; } finally { clearTimeout(timeout); }
}

test("shows the changes rail and opens its clean list when content root is the Git root", async ({ page, project, resources }) => {
  await exec("git", ["init", "-q"], { cwd: project.content });
  await exec("git", ["config", "user.name", "E2E"], { cwd: project.content });
  await exec("git", ["config", "user.email", "e2e@example.test"], { cwd: project.content });
  await exec("git", ["config", "commit.gpgSign", "false"], { cwd: project.content });
  await exec("git", ["add", "."], { cwd: project.content });
  await exec("git", ["commit", "-qm", "initial"], { cwd: project.content });

  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [cliPath, "dev", "--config", project.config, "--port", String(port)], {
    cwd: project.root, stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  let failure: Error | undefined;
  child.stdout?.on("data", (chunk) => { output = (output + chunk).slice(-16_384); });
  child.stderr?.on("data", (chunk) => { output = (output + chunk).slice(-16_384); });
  child.on("error", (error) => { failure = error; });
  resources.push(() => stop(child));

  const deadline = Date.now() + 30_000;
  while (true) {
    if (failure) throw failure;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Dev server exited:\n${output}`);
    try {
      const response = await fetch(`${origin}/api/v1/bootstrap`, { signal: AbortSignal.timeout(1_000) });
      if (response.status === 200) break;
    } catch { /* Startup may not yet have bound the port. */ }
    if (Date.now() >= deadline) throw new Error(`Dev server startup exceeded 30s:\n${output}`);
    await delay(100);
  }

  const response = await fetch(`${origin}/api/v1/git/status`);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { available: true, files: [] } });

  await page.goto(origin);
  const changes = page.getByRole("button", { name: /Changes/ });
  await expect(changes).toBeVisible();
  await changes.click();
  await expect(page.getByRole("heading", { name: "Changes", exact: true })).toBeVisible();
  await expect(page.getByText("There are no uncommitted changes.")).toBeVisible();
});
