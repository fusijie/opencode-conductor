#!/usr/bin/env node
// Zero-dependency installer for the opencode-conductor OpenCode plugin package.
// Usage: node setup.mjs <install|uninstall|status>

import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const TARGET_REL = join('plugins', 'opencode-conductor');

const SOURCES = [
  { rel: 'package.json', src: join(SCRIPT_DIR, 'package.json') },
  { rel: join('plugin', 'index.js'), src: join(SCRIPT_DIR, 'plugin', 'index.js') },
  {
    rel: join('prompts', 'orchestrator_append.md'),
    src: join(SCRIPT_DIR, 'prompts', 'orchestrator_append.md'),
  },
];

function usage() {
  return [
    'Usage: node setup.mjs <install|uninstall|status>',
    '',
    'Config directory precedence:',
    '  1. OPENCODE_CONFIG_DIR',
    '  2. XDG_CONFIG_HOME/opencode',
    '  3. ~/.config/opencode',
  ].join('\n');
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function resolveConfigDir(env = process.env) {
  if (nonEmpty(env.OPENCODE_CONFIG_DIR)) return resolve(env.OPENCODE_CONFIG_DIR);
  if (nonEmpty(env.XDG_CONFIG_HOME)) return resolve(env.XDG_CONFIG_HOME, 'opencode');
  const home = nonEmpty(env.HOME) ? env.HOME : homedir();
  return resolve(home, '.config', 'opencode');
}

function tryLstat(path) {
  try {
    return lstatSync(path);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function loadSources() {
  return SOURCES.map((entry) => {
    let content;
    try {
      content = readFileSync(entry.src);
    } catch (err) {
      throw new Error(`missing or unreadable source file: ${entry.src} (${err.code || err.message})`);
    }
    return { ...entry, content };
  });
}

function dirConflict(stat, label) {
  return stat.isSymbolicLink() ? `${label} is an unmanaged symlink` : `${label} is not a directory`;
}

function structureConflict(configDir) {
  const pluginsDir = join(configDir, 'plugins');
  const pluginsStat = tryLstat(pluginsDir);
  if (pluginsStat && !pluginsStat.isDirectory()) {
    return dirConflict(pluginsStat, 'plugins path');
  }

  const targetDir = join(configDir, TARGET_REL);
  const targetStat = tryLstat(targetDir);
  if (!targetStat) return null;
  if (!targetStat.isDirectory()) return dirConflict(targetStat, 'target directory');

  const packageEntries = [
    ['plugin', 'index.js'],
    ['prompts', 'orchestrator_append.md'],
  ];
  const allowedTop = ['package.json', ...packageEntries.map(([name]) => name)];
  const unknownTop = readdirSync(targetDir).filter((name) => !allowedTop.includes(name));
  if (unknownTop.length > 0) {
    return `target directory contains legacy or unknown entries: ${unknownTop.join(', ')}`;
  }

  for (const [name, expectedFile] of packageEntries) {
    const dir = join(targetDir, name);
    const stat = tryLstat(dir);
    if (!stat) continue;
    if (!stat.isDirectory()) return dirConflict(stat, `${name} path`);
    const unknown = readdirSync(dir).filter((entry) => entry !== expectedFile);
    if (unknown.length > 0) {
      return `${name} directory contains unknown entries: ${unknown.join(', ')}`;
    }
  }
  return null;
}

function inspect(configDir, sources) {
  const targetDir = join(configDir, TARGET_REL);
  const conflict = structureConflict(configDir);
  if (conflict) return { targetDir, conflict };

  const files = sources.map(({ rel, content }) => {
    const target = join(targetDir, rel);
    const stat = tryLstat(target);
    if (!stat) return { target, content, state: 'missing' };
    if (!stat.isFile()) {
      return {
        target,
        content,
        state: 'modified',
        reason: stat.isSymbolicLink() ? 'unmanaged symlink' : 'not a regular file',
      };
    }
    const existing = readFileSync(target);
    return existing.equals(content)
      ? { target, content, state: 'installed' }
      : { target, content, state: 'modified', reason: 'content differs' };
  });
  return { targetDir, files };
}

function removeEmptyDir(dir) {
  try {
    rmdirSync(dir);
  } catch {
    // Not empty or already gone: leave it alone.
  }
}

function install(configDir, sources) {
  const info = inspect(configDir, sources);
  if (info.conflict) {
    console.error(`conflict ${info.targetDir} (${info.conflict})`);
    console.error('refusing to install: nothing was changed');
    return 1;
  }

  const modified = info.files.filter((file) => file.state === 'modified');
  if (modified.length > 0) {
    for (const file of modified) console.error(`conflict ${file.target} (${file.reason})`);
    console.error('refusing to install: nothing was changed');
    return 1;
  }

  const pending = info.files.filter((file) => file.state === 'missing');
  if (pending.length === 0) {
    for (const file of info.files) console.log(`unchanged ${file.target}`);
    return 0;
  }

  const dirs = [
    join(configDir, 'plugins'),
    info.targetDir,
    join(info.targetDir, 'plugin'),
    join(info.targetDir, 'prompts'),
  ];
  const existed = new Map(dirs.map((dir) => [dir, tryLstat(dir) !== null]));
  const created = [];
  try {
    for (const file of info.files) {
      if (file.state === 'installed') {
        console.log(`unchanged ${file.target}`);
        continue;
      }
      mkdirSync(dirname(file.target), { recursive: true });
      // "wx" fails instead of overwriting if a file appeared concurrently.
      writeFileSync(file.target, file.content, { flag: 'wx' });
      created.push(file.target);
      console.log(`installed ${file.target}`);
    }
  } catch (err) {
    for (const file of created.reverse()) {
      try {
        unlinkSync(file);
      } catch {
        // Best-effort rollback.
      }
    }
    for (const dir of dirs.slice().reverse()) {
      if (!existed.get(dir)) removeEmptyDir(dir);
    }
    throw err;
  }
  return 0;
}

function uninstall(configDir, sources) {
  const info = inspect(configDir, sources);
  if (info.conflict) {
    console.log(`kept ${info.targetDir} (conflict: ${info.conflict}; left untouched)`);
    return 0;
  }

  for (const file of info.files) {
    if (file.state === 'missing') {
      console.log(`missing ${file.target}`);
    } else if (file.state === 'installed') {
      unlinkSync(file.target);
      console.log(`removed ${file.target}`);
    } else {
      console.log(`kept ${file.target} (${file.reason}; left untouched)`);
    }
  }
  removeEmptyDir(join(info.targetDir, 'prompts'));
  removeEmptyDir(join(info.targetDir, 'plugin'));
  removeEmptyDir(info.targetDir);
  return 0;
}

function status(configDir, sources) {
  const info = inspect(configDir, sources);
  console.log(`config ${configDir}`);
  if (info.conflict) {
    console.log(`conflict ${info.targetDir} (${info.conflict})`);
    return 0;
  }
  for (const file of info.files) {
    console.log(`${file.state} ${file.target}${file.reason ? ` (${file.reason})` : ''}`);
  }
  return 0;
}

function main(argv) {
  const command = argv[0];
  if (argv.length !== 1 || !['install', 'uninstall', 'status'].includes(command)) {
    console.error(usage());
    return 1;
  }
  try {
    const configDir = resolveConfigDir();
    const sources = loadSources();
    if (command === 'install') return install(configDir, sources);
    if (command === 'uninstall') return uninstall(configDir, sources);
    return status(configDir, sources);
  } catch (err) {
    console.error(`error: ${err.message}`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
