import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const SETUP_SOURCE = join(HERE, 'setup.mjs');

const PLUGIN_SOURCE = '// virtual opencode-conductor plugin\nexport default function conductor() {}\n';
const REL_TARGET = join('plugins', 'opencode-conductor', 'index.js');

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'oc-setup-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const srcDir = join(root, 'src');
  mkdirSync(join(srcDir, 'plugin'), { recursive: true });
  assert.ok(existsSync(SETUP_SOURCE), `missing setup.mjs at ${SETUP_SOURCE}`);
  copyFileSync(SETUP_SOURCE, join(srcDir, 'setup.mjs'));
  writeFileSync(join(srcDir, 'plugin', 'index.js'), PLUGIN_SOURCE);

  const configDir = join(root, 'config');
  const xdgDir = join(root, 'xdg');
  const homeDir = join(root, 'home');
  mkdirSync(xdgDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });

  const pluginsDir = join(configDir, 'plugins');
  const targetDir = join(pluginsDir, 'opencode-conductor');
  const target = join(configDir, REL_TARGET);

  function run(args, envOverrides = {}) {
    const env = {
      ...process.env,
      HOME: homeDir,
      XDG_CONFIG_HOME: xdgDir,
      OPENCODE_CONFIG_DIR: configDir,
    };
    for (const [key, value] of Object.entries(envOverrides)) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    return spawnSync(process.execPath, ['setup.mjs', ...args], {
      cwd: srcDir,
      env,
      encoding: 'utf8',
    });
  }

  return {
    root,
    srcDir,
    configDir,
    xdgDir,
    homeDir,
    pluginsDir,
    targetDir,
    target,
    run,
  };
}

test('install writes only the single plugin entry with exact source contents', (t) => {
  const f = makeFixture(t);

  const install = f.run(['install']);
  assert.equal(install.status, 0, `stdout:\n${install.stdout}\nstderr:\n${install.stderr}`);

  assert.equal(readFileSync(f.target, 'utf8'), PLUGIN_SOURCE);
  assert.deepEqual(readdirSync(f.configDir), ['plugins']);
  assert.deepEqual(readdirSync(f.pluginsDir), ['opencode-conductor']);
  assert.deepEqual(readdirSync(f.targetDir), ['index.js']);

  const status = f.run(['status']);
  assert.equal(status.status, 0, `stderr:\n${status.stderr}`);
  assert.match(status.stdout, new RegExp(`installed\\s+${escapeRegExp(f.target)}`));
});

test('install is idempotent when the identical file already exists', (t) => {
  const f = makeFixture(t);

  assert.equal(f.run(['install']).status, 0);
  const before = statSync(f.target);

  const second = f.run(['install']);
  assert.equal(second.status, 0, `stderr:\n${second.stderr}`);
  assert.match(second.stdout, /unchanged/);
  assert.equal(readFileSync(f.target, 'utf8'), PLUGIN_SOURCE);
  assert.equal(statSync(f.target).mtimeMs, before.mtimeMs, 'identical target must not be rewritten');
});

test('install refuses a target with different content without modifying it', (t) => {
  const f = makeFixture(t);
  mkdirSync(f.targetDir, { recursive: true });
  writeFileSync(f.target, '// user modified plugin\n');

  const result = f.run(['install']);
  assert.notEqual(result.status, 0, 'conflict must fail');
  assert.equal(readFileSync(f.target, 'utf8'), '// user modified plugin\n');
});

test('install refuses a non-regular target entry and does not overwrite it', (t) => {
  const f = makeFixture(t);
  mkdirSync(f.target, { recursive: true });

  const result = f.run(['install']);
  assert.notEqual(result.status, 0);
  assert.equal(lstatSync(f.target).isDirectory(), true);
});

test('install refuses when the target directory contains another plugin entry', (t) => {
  const f = makeFixture(t);
  mkdirSync(f.targetDir, { recursive: true });
  writeFileSync(join(f.targetDir, 'other-plugin.js'), '// foreign plugin entry\n');

  const result = f.run(['install']);
  assert.notEqual(result.status, 0, 'foreign entry must block install');
  assert.equal(existsSync(f.target), false, 'index.js must not be created');
  assert.equal(readFileSync(join(f.targetDir, 'other-plugin.js'), 'utf8'), '// foreign plugin entry\n');

  const status = f.run(['status']);
  assert.equal(status.status, 0, `stderr:\n${status.stderr}`);
  assert.match(status.stdout, /conflict\s+.*index\.js/);
});

test('install refuses an unmanaged symlink target directory and writes nothing through it', (t) => {
  const f = makeFixture(t);
  const external = join(f.root, 'external-target');
  mkdirSync(external, { recursive: true });
  mkdirSync(f.pluginsDir, { recursive: true });
  symlinkSync(external, f.targetDir, 'dir');

  const result = f.run(['install']);
  assert.notEqual(result.status, 0, 'symlink target directory must be rejected');
  assert.equal(lstatSync(f.targetDir).isSymbolicLink(), true, 'symlink must be left in place');
  assert.deepEqual(readdirSync(external), [], 'nothing may be written through the symlink');

  const status = f.run(['status']);
  assert.equal(status.status, 0, `stderr:\n${status.stderr}`);
  assert.match(status.stdout, /conflict\s+.*index\.js/);
});

test('install refuses a symlinked plugins directory and writes nothing through it', (t) => {
  const f = makeFixture(t);
  const externalPlugins = join(f.root, 'external-plugins');
  mkdirSync(externalPlugins, { recursive: true });
  mkdirSync(f.configDir, { recursive: true });
  symlinkSync(externalPlugins, f.pluginsDir, 'dir');

  const result = f.run(['install']);
  assert.notEqual(result.status, 0, 'symlinked plugins directory must be rejected');
  assert.deepEqual(readdirSync(externalPlugins), []);
});

test('uninstall never follows an unmanaged symlink target directory', (t) => {
  const f = makeFixture(t);
  const external = join(f.root, 'external-target');
  mkdirSync(external, { recursive: true });
  writeFileSync(join(external, 'index.js'), PLUGIN_SOURCE);
  mkdirSync(f.pluginsDir, { recursive: true });
  symlinkSync(external, f.targetDir, 'dir');

  const result = f.run(['uninstall']);
  assert.equal(result.status, 0, `stderr:\n${result.stderr}`);
  assert.match(result.stdout, /kept/);
  assert.equal(readFileSync(join(external, 'index.js'), 'utf8'), PLUGIN_SOURCE, 'must not delete through symlink');
  assert.equal(lstatSync(f.targetDir).isSymbolicLink(), true);
});

test('uninstall removes the installed file and is idempotent', (t) => {
  const f = makeFixture(t);
  assert.equal(f.run(['install']).status, 0);

  const first = f.run(['uninstall']);
  assert.equal(first.status, 0, `stderr:\n${first.stderr}`);
  assert.equal(existsSync(f.target), false);
  assert.equal(existsSync(f.targetDir), false, 'empty dedicated target dir should be cleaned up');

  const second = f.run(['uninstall']);
  assert.equal(second.status, 0, `stderr:\n${second.stderr}`);
  assert.equal(existsSync(f.target), false);
});

test('uninstall preserves user-modified files', (t) => {
  const f = makeFixture(t);
  assert.equal(f.run(['install']).status, 0);
  writeFileSync(f.target, '// user modified plugin\n');

  const result = f.run(['uninstall']);
  assert.equal(result.status, 0, `stderr:\n${result.stderr}`);
  assert.match(result.stdout, /kept/);
  assert.equal(readFileSync(f.target, 'utf8'), '// user modified plugin\n');

  const status = f.run(['status']);
  assert.equal(status.status, 0);
  assert.match(status.stdout, /modified\s+.*index\.js/);
});

test('uninstall leaves the directory alone when foreign entries are present', (t) => {
  const f = makeFixture(t);
  assert.equal(f.run(['install']).status, 0);
  writeFileSync(join(f.targetDir, 'other-plugin.js'), '// foreign plugin entry\n');

  const result = f.run(['uninstall']);
  assert.equal(result.status, 0, `stderr:\n${result.stderr}`);
  assert.match(result.stdout, /kept/);
  assert.equal(readFileSync(f.target, 'utf8'), PLUGIN_SOURCE, 'conflict directory must be left untouched');
  assert.equal(readFileSync(join(f.targetDir, 'other-plugin.js'), 'utf8'), '// foreign plugin entry\n');
});

test('status reports missing target and never creates config directories', (t) => {
  const f = makeFixture(t);

  const status = f.run(['status']);
  assert.equal(status.status, 0, `stderr:\n${status.stderr}`);
  assert.match(status.stdout, /missing\s+.*opencode-conductor.*index\.js/);
  assert.equal(existsSync(f.configDir), false, 'status must not create the config directory');
});

test('config directory resolution: OPENCODE_CONFIG_DIR wins over XDG and HOME', (t) => {
  const f = makeFixture(t);
  assert.equal(f.run(['install']).status, 0);
  assert.equal(existsSync(f.target), true);
  assert.equal(existsSync(join(f.xdgDir, 'opencode', REL_TARGET)), false);
  assert.equal(existsSync(join(f.homeDir, '.config', 'opencode', REL_TARGET)), false);
});

test('config directory resolution: XDG_CONFIG_HOME/opencode is used when OPENCODE_CONFIG_DIR is absent or empty', (t) => {
  const f = makeFixture(t);
  const result = f.run(['install'], { OPENCODE_CONFIG_DIR: '' });
  assert.equal(result.status, 0, `stderr:\n${result.stderr}`);
  assert.equal(existsSync(join(f.xdgDir, 'opencode', REL_TARGET)), true);
  assert.equal(existsSync(join(f.homeDir, '.config', 'opencode', REL_TARGET)), false);
});

test('config directory resolution: falls back to ~/.config/opencode', (t) => {
  const f = makeFixture(t);
  const result = f.run(['install'], { OPENCODE_CONFIG_DIR: undefined, XDG_CONFIG_HOME: undefined });
  assert.equal(result.status, 0, `stderr:\n${result.stderr}`);
  assert.equal(existsSync(join(f.homeDir, '.config', 'opencode', REL_TARGET)), true);
  assert.equal(existsSync(join(f.xdgDir, 'opencode')), false);
});

test('invalid or missing command fails with usage and does not touch config', (t) => {
  const f = makeFixture(t);
  const noArgs = f.run([]);
  assert.notEqual(noArgs.status, 0);
  const bogus = f.run(['bogus']);
  assert.notEqual(bogus.status, 0);
  assert.equal(existsSync(f.configDir), false);
});

test('install fails cleanly when the source plugin is missing', (t) => {
  const f = makeFixture(t);
  rmSync(join(f.srcDir, 'plugin', 'index.js'));

  const result = f.run(['install']);
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(f.target), false);
  assert.equal(existsSync(f.configDir), false, 'no partial install on missing source');
});
