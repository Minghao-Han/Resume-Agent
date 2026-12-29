#!/usr/bin/env node

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

// ---------------------------------------------------------------------------
// Package-relative paths (once published, this script lives at
// <package_root>/bin/resume-agent.js)
// ---------------------------------------------------------------------------
const PACKAGE_ROOT = path.resolve(__dirname, '..');
const NEXT_DIR = PACKAGE_ROOT; // `next start` needs to run against the directory containing .next (or pass it explicitly)
const PRISMA_SCHEMA_PATH = path.join(PACKAGE_ROOT, 'prisma', 'schema.prisma');
const MIGRATIONS_DIR = path.join(PACKAGE_ROOT, 'prisma', 'migrations');
// Prisma 7 reads datasource.url exclusively from this config file — the
// schema.prisma datasource block deliberately has no url. Passing --config
// explicitly (rather than relying on cwd-based auto-discovery) avoids any
// ambiguity from how different platforms/package managers lay out a global
// install's working directory.
const PRISMA_CONFIG_PATH = path.join(PACKAGE_ROOT, 'prisma.config.ts');
const { version: PACKAGE_VERSION, config: PACKAGE_CONFIG } = require(path.join(PACKAGE_ROOT, 'package.json'));
// Records the last migration folder name successfully applied by this CLI —
// lets a normal launch skip spawning the Prisma CLI entirely when nothing
// has changed. See runMigrations() for why this is safe.
const MIGRATION_MARKER_NAME = '.last-migration';

const DEFAULT_PORT = String(PACKAGE_CONFIG.default_port);
const PORT = process.env.PORT || DEFAULT_PORT;
const HOST = process.env.HOST || 'localhost';

function log(msg) {
  console.log(`[resume-agent] ${msg}`);
}

function fail(msg, err) {
  console.error(`[resume-agent] Error: ${msg}`);
  if (err) console.error(err);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Step 1: locate / create ~/.resume-agent on first run
// ---------------------------------------------------------------------------
function ensureDataDir() {
  const dataDir = path.join(os.homedir(), '.resume-agent');
  const storageDir = path.join(dataDir, 'storage', 'resumes');

  for (const dir of [dataDir, storageDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      log(`Created directory: ${dir}`);
    }
  }

  return { dataDir, storageDir, dbPath: path.join(dataDir, 'dev.db') };
}

// ---------------------------------------------------------------------------
// Step 2: set DATABASE_URL — this is what fixes the "relative path" hazard:
// no matter which cwd the user launches from, DATABASE_URL always points at
// the fixed, per-user data directory.
// ---------------------------------------------------------------------------
function setEnv({ dataDir, dbPath, storageDir }) {
  // Prisma's `file:` datasource URLs are always documented/used with forward
  // slashes, regardless of platform (see the checked-in .env's
  // `file:./dev.db`) — on Windows, `dbPath` from path.join() is backslash-
  // separated (e.g. `C:\Users\name\.resume-agent\dev.db`), which the JS
  // driver (@prisma/adapter-better-sqlite3) tolerates fine (it just strips
  // the `file:` prefix and hands the rest straight to the OS file APIs,
  // never parsing it as a real URL), but Prisma's separate compiled
  // migrate-engine has historically been stricter about `file:` URL
  // formatting on Windows. Normalizing to forward slashes here matches
  // Prisma's own convention and avoids relying on the migrate engine's
  // tolerance for backslashes, which hasn't been verified.
  process.env.DATABASE_URL = 'file:' + dbPath.split(path.sep).join('/');
  // If app code elsewhere also reads/writes storage/resumes via a relative
  // path, it should read this env var too, instead of joining process.cwd().
  process.env.RESUME_STORAGE_DIR = storageDir;
  // The agent runtime reads its .env, user skills, plan cache and run logs from here.
  process.env.RESUME_AGENT_DATA_DIR = dataDir;
  log(`DATABASE_URL = ${process.env.DATABASE_URL}`);
  log(`RESUME_STORAGE_DIR = ${process.env.RESUME_STORAGE_DIR}`);
  log(`RESUME_AGENT_DATA_DIR = ${process.env.RESUME_AGENT_DATA_DIR}`);
}

// ---------------------------------------------------------------------------
// Step 3: run migrations
//
// `prisma migrate deploy` only ever applies migrations that aren't already
// recorded as applied, in order — it never drops/resets/diffs anything, so
// running it repeatedly is safe by design (this is the same command CI/CD
// pipelines run on every deploy). It cannot cause data loss on its own.
//
// What it *does* cost is time: spawning the Prisma CLI, loading its bundle,
// connecting, and diffing the migrations table happens on every single
// launch, even when there's nothing to do — noticeably slowing down what
// should be an instant local app start.
//
// So: skip spawning it at all when nothing has changed. We key this on the
// actual contents of prisma/migrations/ (the latest migration folder name),
// not just "have we ever migrated" — so a newer resume-agent version that
// ships new migrations is still picked up automatically, and the marker is
// only ever written *after* a successful `migrate deploy`, so a failed or
// interrupted run can never leave the marker out of sync with real DB state.
// ---------------------------------------------------------------------------
function latestMigrationName() {
  if (!fs.existsSync(MIGRATIONS_DIR)) return null;
  const names = fs
    .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  return names.length > 0 ? names[names.length - 1] : null;
}

function runMigrations(dataDir) {
  if (!fs.existsSync(PRISMA_SCHEMA_PATH)) {
    fail(`Prisma schema not found: ${PRISMA_SCHEMA_PATH}\nMake sure prisma/schema.prisma is included in the published package.`);
  }
  if (!fs.existsSync(PRISMA_CONFIG_PATH)) {
    fail(
      `Prisma config file not found: ${PRISMA_CONFIG_PATH}\n` +
        "datasource.url is read from this file (schema.prisma has no url) — " +
        'make sure prisma.config.ts is included in the published package (package.json\'s "files" field).'
    );
  }

  const marker = path.join(dataDir, MIGRATION_MARKER_NAME);
  const latest = latestMigrationName();
  const lastApplied = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim() : null;

  if (latest && latest === lastApplied) {
    return; // already up to date as of the last successful run — nothing to do
  }

  log('Checking and applying database migrations...');

  const result = spawnSync(
    process.execPath,
    [
      require.resolve('prisma/build/index.js', { paths: [PACKAGE_ROOT] }),
      'migrate',
      'deploy',
      '--schema',
      PRISMA_SCHEMA_PATH,
      '--config',
      PRISMA_CONFIG_PATH,
    ],
    {
      stdio: 'inherit',
      env: process.env,
      cwd: PACKAGE_ROOT,
    }
  );

  if (result.error) {
    fail('Failed to run `prisma migrate deploy`', result.error);
  }
  if (result.status !== 0) {
    fail(`\`prisma migrate deploy\` exited with code ${result.status}`);
  }

  if (latest) fs.writeFileSync(marker, latest);
  log('Migrations up to date.');
}

// ---------------------------------------------------------------------------
// Step 3b: when a Turso database is configured, bring its schema up to date
//
// `prisma migrate deploy` (Prisma 7.9.1) only accepts `file:` URLs for SQLite
// (a libsql:// URL fails with P1013), so the remote schema is handled by the
// app's own runner in src/lib/database/core.mjs — the same code the settings
// page's "应用数据库结构" runs. It applies only migrations that are not yet
// recorded in `_prisma_migrations` (rows written by Prisma itself count), each
// in one transaction with its bookkeeping row, and never drops or resets
// anything. The local file step above stays exactly as it was; with no
// TURSO_DATABASE_URL this step does nothing at all.
//
// The configuration is read the way the server reads it: the process
// environment with the data-dir .env values of the Turso keys on top.
// ---------------------------------------------------------------------------
async function runTursoMigrations(dataDir) {
  const core = await import(pathToFileURL(path.join(PACKAGE_ROOT, 'src', 'lib', 'database', 'core.mjs')).href);
  const envPath = path.join(dataDir, '.env');
  const fileValues = fs.existsSync(envPath) ? require('dotenv').parse(fs.readFileSync(envPath)) : null;
  const selection = core.selectDatabase(core.databaseSource(process.env, fileValues));
  if (selection.kind === 'local') return;
  if (selection.kind === 'invalid') {
    fail(`TURSO_DATABASE_URL is not usable: ${selection.error} Fix or clear it in ${envPath}.`);
  }

  // Only the host is printed; the token is never printed or logged.
  log(`Using the Turso database at ${new URL(selection.url).host} — checking its schema...`);
  const mask = (text) => (selection.authToken === '' ? text : text.split(selection.authToken).join('***'));
  const { createClient } = require('@libsql/client');
  const db = core.libsqlExecutor(createClient({ url: selection.url, authToken: selection.authToken || undefined }));
  try {
    const result = await core.applyMigrations(db, core.readMigrationFiles(MIGRATIONS_DIR, fs));
    if (result.applied.length > 0) log(`Applied ${result.applied.length} migration(s) to Turso: ${result.applied.join(', ')}`);
    if (result.checksumMismatch.length > 0) {
      log(`Warning: these applied migrations differ from their recorded checksum (left as they are): ${result.checksumMismatch.join(', ')}`);
    }
    log('Turso schema up to date.');
  } catch (err) {
    fail(`Could not update the Turso database schema: ${mask(err instanceof Error ? err.message : String(err))}`);
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Step 5: open the default browser, cross-platform (no extra dependency)
// ---------------------------------------------------------------------------
function openBrowser(url) {
  const platform = process.platform;
  let cmd;
  let args;

  if (platform === 'darwin') {
    cmd = 'open';
    args = [url];
  } else if (platform === 'win32') {
    cmd = 'cmd';
    args = ['/c', 'start', '""', url];
  } else {
    cmd = 'xdg-open';
    args = [url];
  }

  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
  } catch (err) {
    // Failing to open a browser shouldn't block the server from starting —
    // just tell the user to open it themselves.
    log(`Could not open the browser automatically — please visit ${url} manually.`);
  }
}

// ---------------------------------------------------------------------------
// Re-link native/special dependencies Turbopack "externalized" at build time
// (better-sqlite3, @prisma/client).
//
// `next build` (Turbopack) vendors dependencies that can't be bundled into a
// JS chunk under `.next/node_modules/<content-hash>/` as symlinks into the
// real top-level `node_modules/`, and the compiled output require()s them
// by that hashed name, relying on Node's normal node_modules resolution to
// find that directory. npm strips this at publish time (see
// scripts/relocate-next-native-deps.mjs for why, and why copying the real
// file content — an earlier, WRONG version of this fix — breaks on any
// machine other than the one that built the package: better-sqlite3 ships
// a compiled native binary specific to one OS/architecture, so shipping the
// maintainer's own compiled copy fails to load anywhere else).
//
// The correct fix: better-sqlite3 and @prisma/client are already real
// dependencies of resume-agent, so a normal `npm install` already fetched
// the platform-correct build for *this* machine into this package's own
// node_modules/. All that's missing is the hashed alias the compiled output
// looks for — so recreate it here as a fresh symlink into the real,
// already-correctly-installed dependency, using the mapping recorded at
// build time in `.next/vendor-map.json`.
// ---------------------------------------------------------------------------
function ensureNativeVendorModules() {
  const manifestPath = path.join(NEXT_DIR, '.next', 'vendor-map.json');
  const nodeModulesDir = path.join(NEXT_DIR, '.next', 'node_modules');

  if (!fs.existsSync(manifestPath)) return; // normal for a local `next build` during development
  if (fs.existsSync(nodeModulesDir)) return; // already linked on a previous launch

  log('Linking native dependencies externalized at build time (better-sqlite3, etc.)...');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  for (const [hashedRelPath, realRelPath] of Object.entries(manifest)) {
    const linkPath = path.join(nodeModulesDir, ...hashedRelPath.split('/'));
    const targetPath = path.join(PACKAGE_ROOT, 'node_modules', ...realRelPath.split('/'));
    if (!fs.existsSync(targetPath)) {
      fail(
        `Expected dependency not found: ${targetPath}\n` +
          'This should have been installed automatically as one of resume-agent\'s own dependencies — try reinstalling (npm install -g resume-agent).'
      );
    }
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    try {
      // 'junction' is ignored on non-Windows platforms but required on
      // Windows to link a directory without needing elevated privileges
      // (a plain Windows symlink typically does).
      fs.symlinkSync(targetPath, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (err) {
      fail(`Failed to link ${linkPath} -> ${targetPath}`, err);
    }
  }
}

// ---------------------------------------------------------------------------
// Step 4: start the bundled Next.js server
// ---------------------------------------------------------------------------
function startServer() {
  const nextBin = require.resolve('next/dist/bin/next', { paths: [PACKAGE_ROOT] });

  if (!fs.existsSync(path.join(NEXT_DIR, '.next'))) {
    fail(`Build output not found: ${path.join(NEXT_DIR, '.next')}\nMake sure \`next build\` was run and .next was included in the published package.`);
  }

  log(`Starting server: http://${HOST}:${PORT}`);

  const server = spawn(
    process.execPath,
    [nextBin, 'start', NEXT_DIR, '-p', PORT, '-H', HOST],
    {
      stdio: 'inherit',
      env: process.env,
      // `next start <dir>` does NOT chdir the process — it only resolves
      // build artifacts relative to <dir>. Without this, the server's
      // process.cwd() would stay whatever directory the user happened to
      // invoke `resume-agent` from, and the server code that resolves paths
      // from process.cwd() (the built-in skills/ folder in
      // src/lib/agent/runtime.ts, the Typst wasm under node_modules in
      // src/lib/agent/typstServerCompile.ts) would look in the wrong place.
      // Pinning cwd here is what makes process.cwd() the package root.
      cwd: PACKAGE_ROOT,
    }
  );

  server.on('error', (err) => fail('Failed to start the Next.js server', err));

  server.on('exit', (code) => {
    process.exit(code === null ? 1 : code);
  });

  // The server starts up asynchronously — opening the browser before `next
  // start` prints "Ready" is harmless, so just delay slightly to reduce the
  // odds of the user seeing "this site can't be reached" for a moment.
  setTimeout(() => openBrowser(`http://${HOST}:${PORT}`), 1500);

  // Make sure Ctrl+C actually kills the child process too. Windows never
  // delivers a real SIGTERM to a console process (Node just never invokes
  // that listener there), so forwarding it is a no-op on Windows — Ctrl+C
  // (SIGINT) still works fine there and is what actually matters day to
  // day, but SIGBREAK (Ctrl+Break) is the closest thing Windows *does*
  // deliver beyond that, so forward it too.
  const forwardSignal = (signal) => {
    process.on(signal, () => {
      server.kill(signal);
    });
  };
  forwardSignal('SIGINT');
  forwardSignal('SIGTERM');
  if (process.platform === 'win32') forwardSignal('SIGBREAK');

  // Best-effort safety net beyond signal forwarding: Node's 'exit' event
  // fires on more termination paths than any single signal does (e.g. the
  // terminal window being closed), so also kill the child there. This
  // can't catch everything (an abrupt SIGKILL/Task-Manager "End Task" on
  // the parent bypasses Node entirely either way), but it's cheap and
  // reduces the odds of a leftover server process squatting on the port
  // for the next launch.
  process.on('exit', () => {
    if (!server.killed) server.kill();
  });
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--version') || args.includes('-v')) {
    console.log(PACKAGE_VERSION);
    return;
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log(
      [
        `resume-agent v${PACKAGE_VERSION}`,
        '',
        'Usage: resume-agent [options]',
        '',
        'Options:',
        '  --version, -v   Print the version number and exit',
        '  --help, -h      Print this help and exit',
        '',
        'Environment variables:',
        `  PORT            Port to listen on (default ${DEFAULT_PORT})`,
        '  HOST            Host to bind to (default localhost)',
        '',
        'Database (optional, also read from ~/.resume-agent/.env):',
        '  TURSO_DATABASE_URL  Use this Turso database (libsql://, https:// or wss://) instead of the local file',
        '  TURSO_AUTH_TOKEN    Its auth token',
      ].join('\n')
    );
    return;
  }

  log(`resume-agent v${PACKAGE_VERSION}`);
  const paths = ensureDataDir();
  setEnv(paths);
  runMigrations(paths.dataDir);
  await runTursoMigrations(paths.dataDir);
  ensureNativeVendorModules();
  startServer();
}

main().catch((err) => fail('Unexpected error during launch', err));
