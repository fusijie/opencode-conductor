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

const PACKAGE_SOURCE = '{"name":"opencode-conductor","version":"0.0.0-test","type":"module"}\n';
const PLUGIN_SOURCE = '// virtual opencode-conductor plugin\nexport default function conductor() {}\n';
const PROMPT_SOURCE = '# virtual orchestrator append\n\nDo the virtual thing.\n';

const REL_PLUGIN = join('plugins', 'opencode-conductor', 'plugin', 'index.js');

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stateLine(state, path) {
  return new RegExp(`${state}\\s+${escapeRegExp(path)}`);
}

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'oc-setup-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const srcDir = join(root, 'src');
  mkdirSync(join(srcDir, 'plugin'), { recursive: true });
  mkdirSync(join(srcDir, 'prompts'), { recursive: true });
  assert.ok(existsSync(SETUP_SOURCE), `missing setup.mjs at ${SETUP_SOURCE}`);
  copyFileSync(SETUP_SOURCE, join(srcDir, 'setup.mjs'));
  writeFileSync(join(srcDir, 'package.json'), PACKAGE_SOURCE);
  writeFileSync(join(srcDir, 'plugin', 'index.js'), PLUGIN_SOURCE);
  writeFileSync(join(srcDir, 'prompts', 'orchestrator_append.md'), PROMPT_SOURCE);

  const configDir = join(root, 'config');
  const xdgDir = join(root, 'xdg');
  const homeDir = join(root, 'home');
  mkdirSync(xdgDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });

  const pluginsDir = join(configDir, 'plugins');
  const targetDir = join(pluginsDir, 'opencode-conductor');
  const packageTarget = join(targetDir, 'package.json');
  const pluginTarget = join(targetDir, 'plugin', 'index.js');
  const promptTarget = join(targetDir, 'prompts', 'orchestrator_append.md');
  const allTargets = [packageTarget, pluginTarget, promptTarget];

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
    packageTarget,
    pluginTarget,
    promptTarget,
    allTargets,
    run,
  };
}

test('install copies package.json, plugin/index.js and prompts/orchestrator_append.md in repo layout', (t) => {
  const f = makeFixture(t);

  const install = f.run(['install']);
  assert.equal(install.status, 0, `stdout:\n${install.stdout}\nstderr:\n${install.stderr}`);

  assert.equal(readFileSync(f.packageTarget, 'utf8'), PACKAGE_SOURCE);
  assert.equal(readFileSync(f.pluginTarget, 'utf8'), PLUGIN_SOURCE);
  assert.equal(readFileSync(f.promptTarget, 'utf8'), PROMPT_SOURCE);
  assert.deepEqual(readdirSync(f.configDir), ['plugins']);
  assert.deepEqual(readdirSync(f.pluginsDir), ['opencode-conductor']);
  assert.deepEqual(readdirSync(f.targetDir).sort(), ['package.json', 'plugin', 'prompts']);
  assert.deepEqual(readdirSync(join(f.targetDir, 'plugin')), ['index.js']);
  assert.deepEqual(readdirSync(join(f.targetDir, 'prompts')), ['orchestrator_append.md']);
  assert.equal(existsSync(join(f.targetDir, 'index.js')), false, 'no legacy single-file entry');

  const status = f.run(['status']);
  assert.equal(status.status, 0, `stderr:\n${status.stderr}`);
  for (const target of f.allTargets) {
    assert.match(status.stdout, stateLine('installed', target));
  }
});

test('install is idempotent when identical files already exist', (t) => {
  const f = makeFixture(t);

  assert.equal(f.run(['install']).status, 0);
  const before = f.allTargets.map((target) => statSync(target).mtimeMs);

  const second = f.run(['install']);
  assert.equal(second.status, 0, `stderr:\n${second.stderr}`);
  assert.match(second.stdout, /unchanged/);
  f.allTargets.forEach((target, index) => {
    assert.equal(statSync(target).mtimeMs, before[index], `identical target must not be rewritten: ${target}`);
  });
  assert.equal(readFileSync(f.promptTarget, 'utf8'), PROMPT_SOURCE);
});

test('install refuses differing content and does not half-install missing files', (t) => {
  const f = makeFixture(t);
  mkdirSync(dirname(f.packageTarget), { recursive: true });
  mkdirSync(dirname(f.promptTarget), { recursive: true });
  writeFileSync(f.packageTarget, PACKAGE_SOURCE);
  writeFileSync(f.promptTarget, '# user modified prompt\n');

  const result = f.run(['install']);
  assert.notEqual(result.status, 0, 'differing content must fail');
  assert.equal(readFileSync(f.packageTarget, 'utf8'), PACKAGE_SOURCE);
  assert.equal(readFileSync(f.promptTarget, 'utf8'), '# user modified prompt\n');
  assert.equal(existsSync(f.pluginTarget), false, 'missing file must not be created on conflict');
  assert.equal(existsSync(join(f.targetDir, 'plugin')), false);

  const status = f.run(['status']);
  assert.equal(status.status, 0, `stderr:\n${status.stderr}`);
  assert.match(status.stdout, stateLine('installed', f.packageTarget));
  assert.match(status.stdout, stateLine('modified', f.promptTarget));
  assert.match(status.stdout, stateLine('missing', f.pluginTarget));
});

test('install and uninstall refuse to touch a legacy single-file entry', (t) => {
  const f = makeFixture(t);
  mkdirSync(f.targetDir, { recursive: true });
  writeFileSync(join(f.targetDir, 'index.js'), '// legacy single-file plugin\n');

  const install = f.run(['install']);
  assert.notEqual(install.status, 0, 'legacy layout must be rejected');
  assert.equal(readFileSync(join(f.targetDir, 'index.js'), 'utf8'), '// legacy single-file plugin\n');
  for (const target of f.allTargets) assert.equal(existsSync(target), false);

  const status = f.run(['status']);
  assert.equal(status.status, 0, `stderr:\n${status.stderr}`);
  assert.match(status.stdout, /conflict\s+.*opencode-conductor/);

  const uninstall = f.run(['uninstall']);
  assert.equal(uninstall.status, 0, `stderr:\n${uninstall.stderr}`);
  assert.match(uninstall.stdout, /kept/);
  assert.equal(readFileSync(join(f.targetDir, 'index.js'), 'utf8'), '// legacy single-file plugin\n');
  for (const target of f.allTargets) assert.equal(existsSync(target), false);
});

test('install refuses unknown entries inside the plugin package directory', (t) => {
  const f = makeFixture(t);
  mkdirSync(join(f.targetDir, 'plugin'), { recursive: true });
  writeFileSync(join(f.targetDir, 'plugin', 'extra.js'), '// unknown entry\n');

  const result = f.run(['install']);
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(join(f.targetDir, 'plugin', 'extra.js'), 'utf8'), '// unknown entry\n');
  for (const target of f.allTargets) assert.equal(existsSync(target), false);

  const status = f.run(['status']);
  assert.equal(status.status, 0, `stderr:\n${status.stderr}`);
  assert.match(status.stdout, /conflict\s+.*opencode-conductor/);
});

test('install refuses an unmanaged symlink target directory and writes nothing through it', (t) => {
  const f = makeFixture(t);
  const external = join(f.root, 'external-target');
  mkdirSync(external, { recursive: true });
  mkdirSync(f.pluginsDir, { recursive: true });
  symlinkSync(external, f.targetDir, 'dir');

  const result = f.run(['install']);
  assert.notEqual(result.status, 0, 'symlink target directory must be rejected');
  assert.equal(lstatSync(f.targetDir).isSymbolicLink(), true);
  assert.deepEqual(readdirSync(external), []);

  const status = f.run(['status']);
  assert.equal(status.status, 0, `stderr:\n${status.stderr}`);
  assert.match(status.stdout, /conflict\s+.*opencode-conductor/);

  const uninstall = f.run(['uninstall']);
  assert.equal(uninstall.status, 0, `stderr:\n${uninstall.stderr}`);
  assert.match(uninstall.stdout, /kept/);
  assert.deepEqual(readdirSync(external), []);
  assert.equal(lstatSync(f.targetDir).isSymbolicLink(), true);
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

test('install refuses a symlink at a managed file path without half-installing', (t) => {
  const f = makeFixture(t);
  const externalPrompt = join(f.root, 'external-prompt.md');
  writeFileSync(externalPrompt, PROMPT_SOURCE);
  mkdirSync(dirname(f.promptTarget), { recursive: true });
  symlinkSync(externalPrompt, f.promptTarget, 'file');

  const result = f.run(['install']);
  assert.notEqual(result.status, 0, 'symlink managed file must be rejected');
  assert.equal(lstatSync(f.promptTarget).isSymbolicLink(), true);
  assert.equal(existsSync(f.packageTarget), false, 'no partial install before conflict');
  assert.equal(existsSync(f.pluginTarget), false, 'no partial install before conflict');
  assert.equal(readFileSync(externalPrompt, 'utf8'), PROMPT_SOURCE);
});

test('uninstall removes installed files and empty directories, and is idempotent', (t) => {
  const f = makeFixture(t);
  assert.equal(f.run(['install']).status, 0);

  const first = f.run(['uninstall']);
  assert.equal(first.status, 0, `stderr:\n${first.stderr}`);
  for (const target of f.allTargets) assert.equal(existsSync(target), false);
  assert.equal(existsSync(f.targetDir), false, 'empty package directory should be cleaned up');

  const second = f.run(['uninstall']);
  assert.equal(second.status, 0, `stderr:\n${second.stderr}`);
  for (const target of f.allTargets) assert.equal(existsSync(target), false);
});

test('uninstall protects a modified prompt while removing the unchanged plugin entry', (t) => {
  const f = makeFixture(t);
  assert.equal(f.run(['install']).status, 0);
  writeFileSync(f.promptTarget, '# user modified prompt\n');

  const result = f.run(['uninstall']);
  assert.equal(result.status, 0, `stderr:\n${result.stderr}`);
  assert.match(result.stdout, /kept\s+.*orchestrator_append\.md/);
  assert.equal(readFileSync(f.promptTarget, 'utf8'), '# user modified prompt\n', 'modified prompt must be kept');
  assert.equal(existsSync(f.pluginTarget), false, 'unchanged plugin entry must be removed');
  assert.equal(existsSync(f.packageTarget), false, 'unchanged package manifest must be removed');
  assert.equal(existsSync(join(f.targetDir, 'plugin')), false, 'empty plugin directory should be cleaned up');
  assert.equal(existsSync(f.targetDir), true, 'directory remains because the prompt was kept');

  const status = f.run(['status']);
  assert.equal(status.status, 0, `stderr:\n${status.stderr}`);
  assert.match(status.stdout, stateLine('modified', f.promptTarget));
  assert.match(status.stdout, stateLine('missing', f.pluginTarget));
  assert.match(status.stdout, stateLine('missing', f.packageTarget));
});

test('uninstall leaves everything untouched and notifies when unknown entries are present', (t) => {
  const f = makeFixture(t);
  assert.equal(f.run(['install']).status, 0);
  writeFileSync(join(f.targetDir, 'other-plugin.js'), '// foreign plugin entry\n');

  const result = f.run(['uninstall']);
  assert.equal(result.status, 0, `stderr:\n${result.stderr}`);
  assert.match(result.stdout, /kept\s+.*opencode-conductor/);
  assert.equal(readFileSync(f.packageTarget, 'utf8'), PACKAGE_SOURCE);
  assert.equal(readFileSync(f.pluginTarget, 'utf8'), PLUGIN_SOURCE);
  assert.equal(readFileSync(f.promptTarget, 'utf8'), PROMPT_SOURCE);
  assert.equal(readFileSync(join(f.targetDir, 'other-plugin.js'), 'utf8'), '// foreign plugin entry\n');
});

test('status reports missing target and never creates config directories', (t) => {
  const f = makeFixture(t);

  const status = f.run(['status']);
  assert.equal(status.status, 0, `stderr:\n${status.stderr}`);
  for (const target of f.allTargets) {
    assert.match(status.stdout, stateLine('missing', target));
  }
  assert.equal(existsSync(f.configDir), false, 'status must not create the config directory');
});

test('config directory resolution: OPENCODE_CONFIG_DIR wins over XDG and HOME', (t) => {
  const f = makeFixture(t);
  assert.equal(f.run(['install']).status, 0);
  assert.equal(existsSync(f.pluginTarget), true);
  assert.equal(existsSync(join(f.xdgDir, 'opencode', REL_PLUGIN)), false);
  assert.equal(existsSync(join(f.homeDir, '.config', 'opencode', REL_PLUGIN)), false);
});

test('config directory resolution: XDG_CONFIG_HOME/opencode is used when OPENCODE_CONFIG_DIR is absent or empty', (t) => {
  const f = makeFixture(t);
  const result = f.run(['install'], { OPENCODE_CONFIG_DIR: '' });
  assert.equal(result.status, 0, `stderr:\n${result.stderr}`);
  assert.equal(existsSync(join(f.xdgDir, 'opencode', REL_PLUGIN)), true);
  assert.equal(existsSync(join(f.homeDir, '.config', 'opencode', REL_PLUGIN)), false);
});

test('config directory resolution: falls back to ~/.config/opencode', (t) => {
  const f = makeFixture(t);
  const result = f.run(['install'], { OPENCODE_CONFIG_DIR: undefined, XDG_CONFIG_HOME: undefined });
  assert.equal(result.status, 0, `stderr:\n${result.stderr}`);
  assert.equal(existsSync(join(f.homeDir, '.config', 'opencode', REL_PLUGIN)), true);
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

test('install fails cleanly when any source file is missing', (t) => {
  const f = makeFixture(t);
  rmSync(join(f.srcDir, 'prompts', 'orchestrator_append.md'));

  const result = f.run(['install']);
  assert.notEqual(result.status, 0);
  for (const target of f.allTargets) assert.equal(existsSync(target), false);
  assert.equal(existsSync(f.configDir), false, 'no partial install on missing source');
});
