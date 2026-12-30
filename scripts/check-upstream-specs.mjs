#!/usr/bin/env node
/* global AbortController, clearTimeout, fetch, setTimeout */
/**
 * Validates Onesetup's bundled `CLIENT_SPECS` metadata against `ALL_ADAPTERS` (`--offline`), and
 * optionally verifies that every client's official documentation and published JSON schemas remain
 * reachable online (`--online`).
 *
 * Usage:
 *   node scripts/check-upstream-specs.mjs --offline
 *   node scripts/check-upstream-specs.mjs --online --strict-network --report upstream-specs-report.md
 */
import fs from 'node:fs';
import { ALL_ADAPTERS, CLIENT_SPECS } from '../dist/index.js';

const EXTRA_SCHEMAS = [
  { client: 'claude-code', label: 'SchemaStore Claude Code settings', url: 'https://json.schemastore.org/claude-code-settings.json' },
];

const args = process.argv.slice(2);
const offline = args.includes('--offline');
const strictNetwork = args.includes('--strict-network');
const reportIndex = args.indexOf('--report');
const reportPath = reportIndex >= 0 ? args[reportIndex + 1] : null;

const errors = [];
const warnings = [];
const rows = [];

const adapterIds = new Set(ALL_ADAPTERS.map((a) => a.id));
for (const id of Object.keys(CLIENT_SPECS)) {
  if (!adapterIds.has(id)) errors.push(`CLIENT_SPECS contains unknown adapter "${id}".`);
}

for (const adapter of ALL_ADAPTERS) {
  const spec = CLIENT_SPECS[adapter.id];
  if (!spec) {
    errors.push(`Adapter "${adapter.id}" is missing from CLIENT_SPECS.`);
    continue;
  }
  if (!Array.isArray(spec.docsUrls) || spec.docsUrls.length === 0) {
    errors.push(`CLIENT_SPECS["${adapter.id}"].docsUrls must contain at least one HTTPS URL.`);
  } else {
    for (const url of spec.docsUrls) {
      if (!/^https:\/\//.test(url)) errors.push(`CLIENT_SPECS["${adapter.id}"].docsUrls contains non-HTTPS URL: ${url}`);
    }
  }
  if (spec.supportsScopedRules && !adapter.capabilities.rules) {
    errors.push(`CLIENT_SPECS["${adapter.id}"].supportsScopedRules is true, but adapter.capabilities.rules is false.`);
  }
  if (spec.maxRuleFileChars !== null && (!Number.isInteger(spec.maxRuleFileChars) || spec.maxRuleFileChars <= 0)) {
    errors.push(`CLIENT_SPECS["${adapter.id}"].maxRuleFileChars must be a positive integer or null.`);
  }
  if (spec.maxRuleFileChars === null && adapter.capabilities.rules) {
    errors.push(`CLIENT_SPECS["${adapter.id}"].maxRuleFileChars is null, but adapter.capabilities.rules is true.`);
  }
}

async function checkUrl(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const opts = { method: 'HEAD', redirect: 'follow', signal: controller.signal, headers: { 'User-Agent': 'onesetup-upstream-check/1.0' } };
    let res = await fetch(url, opts);
    if (res.status === 405 || res.status === 403 || res.status === 400) {
      res = await fetch(url, { ...opts, method: 'GET' });
    }
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, status: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

if (!offline) {
  const checks = [
    ...ALL_ADAPTERS.flatMap((adapter) =>
      (CLIENT_SPECS[adapter.id]?.docsUrls ?? []).map((url) => ({ client: adapter.id, label: 'Official docs', url }))
    ),
    ...EXTRA_SCHEMAS,
  ];
  const results = await Promise.all(checks.map(async (item) => ({ ...item, ...(await checkUrl(item.url)) })));
  for (const r of results) {
    rows.push(`| \`${r.client}\` | ${r.label} | ${r.url} | ${r.ok ? 'OK' : `WARN (${r.status})`} |`);
    if (!r.ok) {
      const msg = `${r.client} (${r.label}) returned ${r.status}: ${r.url}`;
      if (strictNetwork && (r.status === 404 || r.status === 410)) errors.push(msg);
      else warnings.push(msg);
    }
  }
}

const reportLines = [
  '# Onesetup Upstream Client Spec Report',
  '',
  `- Mode: ${offline ? 'offline' : 'online'}`,
  `- Adapters checked: ${ALL_ADAPTERS.length}`,
  `- Errors: ${errors.length}`,
  `- Warnings: ${warnings.length}`,
  '',
];
if (rows.length > 0) {
  reportLines.push('| Client | Check | URL | Status |', '| :--- | :--- | :--- | :--- |', ...rows, '');
}
if (errors.length > 0) {
  reportLines.push('## Errors', ...errors.map((e) => `- ${e}`), '');
}
if (warnings.length > 0) {
  reportLines.push('## Warnings', ...warnings.map((w) => `- ${w}`), '');
}
const report = reportLines.join('\n');
if (reportPath) fs.writeFileSync(reportPath, report, 'utf8');
console.log(report);
if (errors.length > 0) process.exitCode = 1;
