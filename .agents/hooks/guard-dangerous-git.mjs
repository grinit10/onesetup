#!/usr/bin/env node
/**
 * Pre-shell guardrail that blocks destructive git and filesystem commands in Antigravity, Claude Code,
 * Codex, and Cursor.
 *
 * This is a seatbelt against accidents, not a sandbox: a command hidden in a script, an alias, or a
 * variable is not seen here. Use each client's permission settings for real enforcement.
 */
import fs from 'node:fs';
import os from 'node:os';

const MAX_DEPTH = 5;

/** Remove heredoc bodies, which are data. Bodies fed to a shell are returned so they can be checked. */
function extractHeredocs(command) {
  const lines = command.split('\n');
  const kept = [];
  const scripts = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    kept.push(line);
    for (const m of line.matchAll(/(?<!<)<<(?!<)(-?)\s*(["']?)([A-Za-z_]\w*)\2/g)) {
      const body = [];
      let j = i + 1;
      while (j < lines.length && (m[1] ? lines[j].replace(/^\t+/, '') : lines[j]) !== m[3]) body.push(lines[j++]);
      if (j >= lines.length) break;
      if (/(?:^|[\s;&|(/])(?:ba|z|da|k)?sh\b[^;&|]*$/.test(line.slice(0, m.index))) scripts.push(body.join('\n'));
      i = j;
    }
  }
  return { command: kept.join('\n'), scripts };
}

/** Find the end of a `$(...)` whose opening parenthesis is at `open`. */
function findClosingParen(text, open) {
  let depth = 0;
  let quote = '';
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"') i += 1;
      else if (ch === quote) quote = '';
    } else if (ch === '\\') i += 1;
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')' && --depth === 0) return i;
  }
  return text.length;
}

/** Split a command line into simple commands (arrays of words), plus any nested command substitutions. */
function tokenize(text) {
  const commands = [];
  const nested = [];
  let words = [];
  let word = '';
  let started = false;
  let quote = '';

  const endWord = () => {
    if (started) words.push(word);
    word = '';
    started = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (quote === "'") {
      if (ch === "'") quote = '';
      else word += ch;
      continue;
    }
    if (ch === '$' && next === '(') {
      const end = findClosingParen(text, i + 1);
      nested.push(text.slice(i + 2, end));
      word += '$()';
      started = true;
      i = end;
      continue;
    }
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end !== -1) {
        nested.push(text.slice(i + 1, end));
        word += '$()';
        started = true;
        i = end;
        continue;
      }
    }
    if (ch === '\\' && next !== undefined) {
      // Only treat the backslash as an escape before shell syntax, so Windows paths like C:\ survive.
      if (next === '\n') i += 1;
      else if (/[\s"'\\$`;&|()<>*?#~]/.test(next)) {
        word += next;
        started = true;
        i += 1;
      } else {
        word += ch;
        started = true;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = '';
      else word += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (ch === '#' && !started) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i += 1;
    } else if (/[;\n|&()]/.test(ch)) endCommand();
    else if (/\s/.test(ch)) endWord();
    else {
      word += ch;
      started = true;
    }
  }
  endCommand();
  return { commands, nested };
}

const baseName = (word) =>
  word
    .replace(/^.*[\\/]/, '')
    .replace(/\.(?:exe|cmd|bat)$/i, '')
    .toLowerCase();

/** True for `-f`, or a cluster such as `-fd` that contains the letter. */
const hasShort = (args, letter) => args.some((a) => /^-[A-Za-z]+$/.test(a) && a.includes(letter));
/** True for the long option, its `=value` form, or an abbreviation git would accept. */
const hasLong = (args, name, shortest = name.length) =>
  args.some((a) => {
    const flag = a.split('=')[0];
    return flag.length >= shortest + 2 && `--${name}`.startsWith(flag);
  });

const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env']);
const isWholeTree = (p) => /^(?:\.\/?|\*|:\/|:\(top\)|:|\.\/\*|\$PWD|\$\{PWD\})$/.test(p);

function checkGit(words) {
  let i = 0;
  while (i < words.length && words[i].startsWith('-')) i += GIT_OPTIONS_WITH_VALUE.has(words[i]) ? 2 : 1;
  const sub = words[i];
  const all = words.slice(i + 1);
  const separator = all.indexOf('--');
  const args = separator === -1 ? all : all.slice(0, separator);
  const operands = [...args.filter((a) => !a.startsWith('-')), ...(separator === -1 ? [] : all.slice(separator + 1))];

  if (sub === 'stash' && all[0] === 'clear') {
    return ['git-stash-clear', '`git stash clear` permanently deletes every stash.'];
  }
  if (sub === 'push') {
    if (hasShort(args, 'f') || args.some((a) => /^--for(?:c|ce|ce-.*)?$/.test(a.split('=')[0])) || hasLong(args, 'mirror', 1)) {
      return ['git-force-push', 'Force-pushing (`git push --force` / `-f`) can overwrite remote history.'];
    }
    if (operands.some((a) => a.startsWith('+'))) {
      return ['git-force-push', 'A `+` refspec force-pushes and can overwrite remote history.'];
    }
    const isDryRun = hasShort(args, 'n') || hasLong(args, 'dry-run', 2);
    if (!isDryRun && (hasShort(args, 'd') || hasLong(args, 'delete', 2) || operands.some((a) => /^:./.test(a)))) {
      return ['git-remote-delete', 'This deletes a branch or tag on the remote.'];
    }
  }
  if (sub === 'reset' && hasLong(args, 'hard', 2)) {
    return ['git-reset-hard', '`git reset --hard` discards uncommitted work.'];
  }
  if (sub === 'clean' && (hasShort(args, 'f') || hasLong(args, 'force', 1)) && !hasShort(args, 'n') && !hasLong(args, 'dry-run', 1)) {
    return ['git-clean-force', '`git clean -f` permanently deletes untracked files.'];
  }
  if (sub === 'branch') {
    const deletes = hasShort(args, 'd') || hasLong(args, 'delete', 1);
    const forced = hasShort(args, 'f') || hasLong(args, 'force', 3);
    if (hasShort(args, 'D') || (deletes && forced)) {
      return ['git-branch-force-delete', '`git branch -D` force-deletes unmerged branches.'];
    }
  }
  if (sub === 'checkout' || sub === 'switch') {
    if (hasShort(args, 'f') || hasLong(args, 'force', 3) || hasLong(args, 'discard-changes', 2)) {
      return ['git-discard-worktree', `\`git ${sub} --force\` discards uncommitted changes.`];
    }
  }
  if (sub === 'checkout' && operands.some(isWholeTree)) {
    return ['git-discard-worktree', '`git checkout .` discards every working tree change.'];
  }
  if (sub === 'restore' && operands.some(isWholeTree)) {
    const stagedOnly =
      (hasShort(args, 'S') || hasLong(args, 'staged', 2)) && !(hasShort(args, 'W') || hasLong(args, 'worktree', 1));
    if (!stagedOnly) return ['git-discard-worktree', '`git restore .` discards every working tree change.'];
  }
  return null;
}

/** One spelling for a path: forward slashes, and `C:/` for the `/c/` and `/mnt/c/` of Git Bash and WSL. */
const foldPath = (p) =>
  p
    .replace(/\\/g, '/')
    .replace(/^\/(?:mnt\/)?([a-z])\//i, '$1:/')
    .toLowerCase();
const HOME = foldPath(os.homedir());

/** Filesystem roots and home directories, in POSIX, Git Bash, cmd, and PowerShell spelling. */
function isCriticalPath(p) {
  const path = p.replace(/\\/g, '/').replace(/\/\*$/, '/').replace(/(.)\/+$/, '$1');
  return (
    foldPath(path) === HOME ||
    /^(?:[A-Za-z]:|\/(?:mnt\/)?[a-z])?\/(?:Users|home)\/[^/]+$/i.test(path) ||
    /^(?:\/+|\/\*|~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$env:USERPROFILE|\$env:HOME|\$env:SystemDrive)$/i.test(path) ||
    /^[A-Za-z]:\/?$/.test(path) ||
    /^\/(?:mnt\/)?[a-z]$/i.test(path) ||
    /^\/(?:home|Users|root|etc|usr|var)$/.test(path) ||
    /^(?:[A-Za-z]:|\/[a-z])\/Users$/i.test(path)
  );
}

function checkDelete(name, args) {
  const reason = ['destructive-root-delete', 'Recursive deletion of a root or home directory.'];
  const targets = args.filter((a) => !a.startsWith('-'));
  if (!targets.some(isCriticalPath)) return null;
  if (name === 'rm' && (hasShort(args, 'r') || hasShort(args, 'R') || hasLong(args, 'recursive', 1))) return reason;
  if (args.some((a) => /^-r(?:e|ec|ecurse.*)?$/i.test(a) || /^\/s$/i.test(a))) return reason;
  return null;
}

const PREFIXES = new Set(['sudo', 'doas', 'env', 'command', 'builtin', 'exec', 'nohup', 'setsid', 'time', 'nice', 'then', 'do', 'else', 'if', 'while', '!', '{', '&']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'pwsh', 'powershell', 'cmd', 'eval']);

function checkCommand(words, depth) {
  let i = 0;
  while (i < words.length) {
    if (/^[A-Za-z_]\w*=/.test(words[i])) i += 1;
    else if (PREFIXES.has(baseName(words[i]))) {
      i += 1;
      // Skip the wrapper's own flags (`sudo -E`, `env -i`, `sudo -u name`).
      while (i < words.length && words[i].startsWith('-')) i += words[i] === '-u' || words[i] === '-n' ? 2 : 1;
    } else break;
  }
  if (i >= words.length) return null;
  const name = baseName(words[i]);
  const args = words.slice(i + 1);

  if (name === 'timeout' || name === 'gtimeout') {
    let start = 0;
    while (start < args.length && args[start].startsWith('-')) start += /^(?:-[ks]|--kill-after|--signal)$/.test(args[start]) ? 2 : 1;
    // The duration comes before the command.
    return checkCommand(args.slice(start + 1), depth);
  }
  if (name === 'git') return checkGit(args);
  if (['rm', 'remove-item', 'ri', 'rmdir', 'rd', 'del', 'erase'].includes(name)) return checkDelete(name, args);
  if (name === 'xargs') {
    const start = args.findIndex((a) => !a.startsWith('-') && !/^\d+$/.test(a));
    return start === -1 ? null : checkCommand(args.slice(start), depth);
  }
  if (SHELLS.has(name)) {
    if (name === 'eval') return check(args.join(' '), depth + 1);
    const flag = args.findIndex((a) => /^(?:-[a-z]*c|-command|\/c|\/k)$/i.test(a));
    if (flag === -1) return null;
    // POSIX shells take one script argument; cmd and PowerShell join everything that follows.
    const isPosix = !['pwsh', 'powershell', 'cmd'].includes(name);
    return check(isPosix ? (args[flag + 1] ?? '') : args.slice(flag + 1).join(' '), depth + 1);
  }
  return null;
}

/** Return `[ruleId, reason]` for the first destructive command found, or null. */
function check(text, depth = 0) {
  if (depth > MAX_DEPTH) return null;
  const { command, scripts } = extractHeredocs(text.replace(/\r\n/g, '\n'));
  const { commands, nested } = tokenize(command);
  for (const words of commands) {
    const hit = checkCommand(words, depth);
    if (hit) return hit;
  }
  for (const inner of [...nested, ...scripts]) {
    const hit = check(inner, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** Work out which client is calling, the command it wants to run, and how it expects the answer. */
function readRequest(payload) {
  if (payload?.hook_event_name === 'beforeShellExecution') {
    return {
      command: String(payload.command ?? ''),
      allow: '{}',
      deny: (message) => JSON.stringify({ permission: 'deny', user_message: message, agent_message: message }),
    };
  }
  if (payload?.toolCall || payload?.hookEventName === 'PreToolUse' || payload?.conversationId) {
    const name = String(payload.toolCall?.name ?? '').toLowerCase();
    const args = payload.toolCall?.args ?? {};
    const isShell = !name || name === 'run_command';
    return {
      command: isShell ? String(args.CommandLine ?? args.commandLine ?? args.command ?? args.cmd ?? '') : '',
      allow: JSON.stringify({ decision: 'allow' }),
      deny: (message) => JSON.stringify({ decision: 'deny', reason: message }),
    };
  }
  const input = payload?.tool_input ?? payload ?? {};
  const raw = input.command ?? input.cmd ?? input.CommandLine ?? '';
  // A list is one command that is already split into words, and joining it would lose where each word ends.
  const words = Array.isArray(raw) && raw.length > 1 ? raw.map(String) : null;
  return { command: words ? '' : String(raw), words, allow: '', deny: null };
}

function main() {
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return 0;
  }
  const request = readRequest(payload);
  const hit = request.words ? checkCommand(request.words, 0) : request.command ? check(request.command) : null;
  if (!hit) {
    process.stdout.write(request.allow);
    return 0;
  }
  const message = `BLOCKED (${hit[0]}): ${hit[1]} Ask the user to run it manually if it is truly needed.`;
  if (request.deny) {
    process.stdout.write(request.deny(message));
    return 0;
  }
  process.stderr.write(`${message}\n`);
  return 2;
}

process.exitCode = main();
