#!/usr/bin/env node
// Zero-dependency installer for the opencode-conductor OpenCode plugin.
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
const SOURCE = join(SCRIPT_DIR, 'plugin', 'index.js');
const TARGET_REL = join('plugins', 'opencode-conductor', 'index.js');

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

function loadSource() {
  try {
    return readFileSync(SOURCE);
  } catch (err) {
    throw new Error(`missing or unreadable source file: ${SOURCE} (${err.code || err.message})`);
  }
}

function dirConflict(stat, label) {
  if (stat.isSymbolicLink()) return `${label} is an unmanaged symlink`;
  return `${label} is not a directory`;
}

function inspect(configDir, content) {
  const pluginsDir = join(configDir, 'plugins');
  const targetDir = join(pluginsDir, 'opencode-conductor');
  const target = join(configDir, TARGET_REL);

  const pluginsStat = tryLstat(pluginsDir);
  if (pluginsStat && !pluginsStat.isDirectory()) {
    return { state: 'conflict', target, reason: dirConflict(pluginsStat, 'plugins path') };
  }

  const targetDirStat = tryLstat(targetDir);
  if (targetDirStat) {
    if (!targetDirStat.isDirectory()) {
      return { state: 'conflict', target, reason: dirConflict(targetDirStat, 'target directory') };
    }
    const foreign = readdirSync(targetDir).filter((name) => name !== 'index.js');
    if (foreign.length > 0) {
      return {
        state: 'conflict',
        target,
        reason: `target directory contains other entries: ${foreign.join(', ')}`,
      };
    }
  }

  const targetStat = tryLstat(target);
  if (!targetStat) return { state: 'missing', target };
  if (!targetStat.isFile()) {
    return { state: 'modified', target, reason: 'target is not a regular file' };
  }
  const existing = readFileSync(target);
  return existing.equals(content)
    ? { state: 'installed', target }
    : { state: 'modified', target, reason: 'content differs' };
}

function removeEmptyDir(dir) {
  try {
    rmdirSync(dir);
  } catch {
    // Not empty or already gone: leave it alone.
  }
}

function install(configDir, content) {
  const info = inspect(configDir, content);
  if (info.state === 'installed') {
    console.log(`unchanged ${info.target}`);
    return 0;
  }
  if (info.state !== 'missing') {
    console.error(`conflict ${info.target} (${info.reason})`);
    console.error('refusing to install: nothing was changed');
    return 1;
  }

  mkdirSync(dirname(info.target), { recursive: true });
  // "wx" fails instead of overwriting if a file appeared concurrently.
  writeFileSync(info.target, content, { flag: 'wx' });
  console.log(`installed ${info.target}`);
  return 0;
}

function uninstall(configDir, content) {
  const info = inspect(configDir, content);
  if (info.state === 'missing') {
    console.log(`missing ${info.target}`);
  } else if (info.state === 'installed') {
    unlinkSync(info.target);
    removeEmptyDir(dirname(info.target));
    console.log(`removed ${info.target}`);
  } else {
    console.log(`kept ${info.target} (${info.state}: ${info.reason}; left untouched)`);
  }
  return 0;
}

function status(configDir, content) {
  const info = inspect(configDir, content);
  console.log(`config ${configDir}`);
  console.log(`${info.state} ${info.target}${info.reason ? ` (${info.reason})` : ''}`);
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
    const content = loadSource();
    if (command === 'install') return install(configDir, content);
    if (command === 'uninstall') return uninstall(configDir, content);
    return status(configDir, content);
  } catch (err) {
    console.error(`error: ${err.message}`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
