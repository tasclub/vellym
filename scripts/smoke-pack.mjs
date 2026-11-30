import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';
import { parse, stringify } from 'yaml';

const root = path.resolve(import.meta.dirname, '..');
const names = ['tickets', 'kanban', 'wbs', 'design'];
const combos = { core: [], tickets: ['tickets'], kanban: ['kanban'], wbs: ['wbs'], design: ['design'], all: names };
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--combo' || !Object.hasOwn(combos, args[1]))) throw Error('Usage: smoke-pack.mjs [--combo core|tickets|kanban|wbs|design|all]');
const run = (cmd, argv, cwd = root, quiet = false) => execFileSync(cmd, argv, { cwd, encoding: 'utf8', stdio: quiet ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
const bin = (name) => path.join(root, 'node_modules/.bin', name);
const temp = await mkdtemp(path.join(tmpdir(), 'vellym-pack-'));
const packs = {};
async function port() {
  const s = createServer();
  await new Promise((resolve, reject) => { s.once('error', reject); s.listen(0, '127.0.0.1', resolve); });
  const n = s.address().port;
  await new Promise((resolve, reject) => s.close(e => e ? reject(e) : resolve()));
  return n;
}
async function findIndex(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name === 'index.html') return true;
    if (entry.isDirectory() && await findIndex(path.join(dir, entry.name))) return true;
  }
  return false;
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
  try { await exited; } finally { clearTimeout(timeout); }
}
async function fixture(content, plugins) {
  const write = async (file, kind, name, spec) => {
    const dest = path.join(content, file); await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, stringify({ apiVersion: 'vellym.tasclub.com/v1', kind, metadata: { name, title: name }, spec }));
  };
  if (plugins.some(p => ['tickets','kanban','wbs'].includes(p))) {
    await write('smoke-tracker.yaml', 'TicketTracker', 'smoke-tracker', { statuses: [{ id: 'todo', label: 'Todo', category: 'open' }], fields: [{ id: 'parent', label: 'Parent', type: 'reference' }], hierarchy: { parentField: 'parent' } });
    await write('+tickets/smoke.yaml', 'Ticket', 'smoke-ticket', { status: 'todo', fields: {}, blocks: [] });
  }
  if (plugins.includes('design')) {
    await write('smoke-design/canvas.yaml', 'DesignCanvas', 'smoke-canvas', { formatVersion: 1 });
    await write('smoke-design/+boards/home.yaml', 'DesignBoard', 'smoke-home', { canvas: 'smoke-canvas', x: 0, y: 0, root: { id: 'root', type: 'frame', width: 320, height: 200, children: [] } });
  }
}
async function combo(name, plugins) {
  const start = Date.now(), dir = await mkdtemp(path.join(temp, `${name}-`));
  let child, browser, output = '';
  try {
    const consumer = path.join(dir, 'consumer'), example = path.join(dir, 'example');
    await mkdir(consumer);
    run('npm', ['init', '-y'], consumer);
    run('npm', ['install', packs.vellym], consumer);
    const cli = path.join(consumer, 'node_modules/.bin/vellym');
    run(cli, ['init', example, '--language', 'ja', ...(plugins.length ? ['--plugins', plugins.join(',')] : [])], consumer);
    run('npm', ['install', '--no-save', packs.vellym, ...(plugins.length ? [packs.api, ...plugins.map(p => packs[p])] : [])], example);
    const config = path.join(example, 'docs/vellym.config.yaml');
    const settings = parse(await readFile(config, 'utf8'));
    await fixture(path.resolve(path.dirname(config), settings.contentRoot ?? '.'), plugins);
    run(cli, ['validate', '--config', config], example);
    run(cli, ['build', '--config', config], example);
    if (!await findIndex(path.resolve(path.dirname(config), settings.outputDir ?? 'dist'))) throw Error('Missing build index.html');
    const origin = `http://127.0.0.1:${await port()}`;
    child = spawn(cli, ['dev', '--config', config, '--port', new URL(origin).port], { cwd: example, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', data => output += data); child.stderr.on('data', data => output += data);
    let boot, failure; child.on('error', e => failure = e);
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (failure) throw failure;
      if (child.exitCode !== null) throw Error(`dev exited: ${output}`);
      try { const response = await fetch(`${origin}/api/v1/bootstrap`, { signal: AbortSignal.timeout(1000) }); if (response.status === 200) { boot = await response.json(); break; } } catch {}
      await delay(100);
    }
    if (!boot) throw Error(`dev startup timeout: ${output}`);
    if ((await fetch(origin)).status !== 200) throw Error('root did not return 200');
    const actual = boot.data.plugins.browserEntries.map(e => e.id).sort();
    if (JSON.stringify(actual) !== JSON.stringify([...plugins].sort())) throw Error(`Plugin mismatch: ${actual} expected ${plugins}`);
    browser = await chromium.launch(); const page = await browser.newPage(); const errors = [];
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(origin); await expect(page.getByRole('treegrid').first()).toBeVisible();
    if (plugins.some(p => ['tickets','kanban','wbs'].includes(p))) {
      await page.getByRole('treegrid').first().getByRole('row', { name: /smoke-tracker/ }).click();
      const modes = page.getByRole('group').filter({ has: page.getByRole('button', { pressed: true }) }).first();
      const order = ['tickets', 'kanban', 'wbs'].filter(p => plugins.includes(p));
      for (const [index, p] of order.entries()) {
        if (index) await modes.getByRole('button').nth(index).click();
        if (p === 'tickets') await expect(page.getByTestId('plugin-list')).toBeVisible();
        if (p === 'kanban') await expect(page.getByTestId('kanban-board')).toBeVisible();
        if (p === 'wbs') await expect(page.getByRole('main').getByRole('treegrid')).toBeVisible();
      }
    }
    if (plugins.includes('design')) {
      await page.getByRole('treegrid').first().getByRole('row', { name: /smoke-canvas/ }).click();
      await expect(page.getByTestId('design-viewport')).toBeVisible();
    }
    await page.close(); if (errors.length) throw Error(`Browser errors: ${errors.join('\n')}`);
    if (/warn[^\n]*plugin|plugin[^\n]*(failed|unable|could not|読み込め)/i.test(output)) throw Error(`Plugin warning: ${output}`);
    console.log(`${name}: ${((Date.now() - start)/1000).toFixed(1)}s`);
  } finally { await browser?.close(); await stop(child); await rm(dir, { recursive: true, force: true }); }
}
try {
  for (const [key, workspace] of Object.entries({ vellym: 'vellym', api: '@vellym/plugin-api', ...Object.fromEntries(names.map(n => [n, `@vellym/${n}`])) })) {
    packs[key] = path.join(temp, JSON.parse(run('npm', ['pack', '--workspace', workspace, '--pack-destination', temp, '--json'], root, true))[0].filename);
    run(bin('publint'), [packs[key]]);
    if (key !== 'vellym') run(bin('attw'), [packs[key], '--profile', 'esm-only']);
  }
  const listing = run('tar', ['-tzf', packs.design], root, true);
  if (listing.includes('.build/') || !listing.includes('package/THIRD-PARTY-NOTICES.md')) throw Error('Invalid design package contents');
  const notices = run('tar', ['-xOzf', packs.design, 'package/THIRD-PARTY-NOTICES.md'], root, true);
  for (const name of ['paper', 'react-colorful', 'jspdf', 'svg2pdf.js']) if (!notices.includes(`## ${name} `)) throw Error(`Missing notice: ${name}`);
  for (const name of args.length ? [args[1]] : Object.keys(combos)) await combo(name, combos[name]);
} finally { await rm(temp, { recursive: true, force: true }); }
