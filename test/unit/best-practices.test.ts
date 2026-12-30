import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLIENT_IDS,
  CLIENT_SPECS,
  detectForeignPersona,
  filterInstructionsForClient,
  lintRenderedRules,
  matchesClientTarget,
  parseClientList,
  prepareInstructionsForClient,
  resolveClientInstructionParts,
  stripForeignPersona,
} from '../../src/core/best-practices.js';

test('CLIENT_SPECS covers every supported client with HTTPS docs and sane limits', () => {
  assert.equal(Object.keys(CLIENT_SPECS).length, CLIENT_IDS.length);
  for (const id of CLIENT_IDS) {
    const spec = CLIENT_SPECS[id];
    assert.ok(spec.docsUrls.length > 0);
    for (const url of spec.docsUrls) assert.match(url, /^https:\/\//);
  }
  assert.equal(CLIENT_SPECS.opencode.personaSensitive, true);
  assert.deepEqual(CLIENT_SPECS.opencode.nativeVendorTokens, ['opencode']);
  assert.equal(CLIENT_SPECS.hermes.personaSensitive, false);
  assert.equal(CLIENT_SPECS.openclaw.personaSensitive, false);
  assert.equal(CLIENT_SPECS['claude-desktop'].personaSensitive, false);
  assert.equal(CLIENT_SPECS.windsurf.maxRuleFileChars, 6_000);
  assert.equal(CLIENT_SPECS.windsurf.hardRuleCharLimit, true);
  assert.equal(CLIENT_SPECS['claude-desktop'].maxRuleFileChars, null);
});

test('parseClientList accepts strings, arrays, empty values, and rejects invalid entries', () => {
  assert.equal(parseClientList(undefined, 'test'), undefined);
  assert.equal(parseClientList(null, 'test'), undefined);
  assert.equal(parseClientList('   ', 'test'), undefined);
  assert.deepEqual(parseClientList('claude-code, codex, claude-code', 'test'), ['claude-code', 'codex']);
  assert.deepEqual(parseClientList(['antigravity', ' cursor ', 'antigravity'], 'test'), ['antigravity', 'cursor']);
  assert.deepEqual(parseClientList([], 'test'), []);
  assert.throws(() => parseClientList([123], 'test'), /expected client ID strings/);
  assert.throws(() => parseClientList(42, 'test'), /expected a client ID string or list/);
  assert.throws(() => parseClientList('not-a-client', 'test'), /unknown client "not-a-client"/);
});

test('matchesClientTarget evaluates allowlists and denylists accurately', () => {
  assert.equal(matchesClientTarget(undefined, 'codex'), true);
  assert.equal(matchesClientTarget({}, 'codex'), true);
  assert.equal(matchesClientTarget({ targets: ['claude-code'] }, 'codex'), false);
  assert.equal(matchesClientTarget({ targets: ['claude-code', 'codex'] }, 'codex'), true);
  assert.equal(matchesClientTarget({ excludeTargets: ['antigravity'] }, 'antigravity'), false);
  assert.equal(matchesClientTarget({ excludeTargets: ['antigravity'] }, 'claude-code'), true);
  assert.equal(matchesClientTarget({ targets: ['claude-code', 'codex'], excludeTargets: ['codex'] }, 'codex'), false);
});

test('resolveClientInstructionParts returns instructions by default and respects perClient overrides', () => {
  const profile = {
    instructions: ['soul', 'identity', 'user', 'tools', 'key-job'] as const,
    perClient: { antigravity: ['user', 'tools'] as const },
  };
  assert.deepEqual(
    resolveClientInstructionParts({ instructions: [...profile.instructions] }, 'antigravity'),
    ['soul', 'identity', 'user', 'tools', 'key-job']
  );
  assert.deepEqual(
    resolveClientInstructionParts({ instructions: [...profile.instructions] }, 'gemini-cli'),
    ['soul', 'identity', 'user', 'tools', 'key-job']
  );
  assert.deepEqual(
    resolveClientInstructionParts({ instructions: [...profile.instructions] }, 'claude-code'),
    ['soul', 'identity', 'user', 'tools', 'key-job']
  );
  assert.deepEqual(
    resolveClientInstructionParts(
      { instructions: [...profile.instructions], perClient: { antigravity: [...profile.perClient.antigravity] } },
      'antigravity'
    ),
    ['user', 'tools']
  );
});

test('filterInstructionsForClient handles only/exclude blocks, code fences, and malformed directives', () => {
  const doc = [
    '# Shared',
    'Always run tests.',
    '<!-- onesetup:only claude-code,codex -->',
    'Use CLI flags.',
    '<!-- onesetup:end-only -->',
    '<!-- onesetup:exclude antigravity -->',
    'Skip for Gemini.',
    '<!-- onesetup:end-exclude -->',
    '```markdown',
    '<!-- onesetup:only nonexistent -->',
    'Example stays untouched.',
    '<!-- onesetup:end-only -->',
    '```',
  ].join('\n');

  const forClaude = filterInstructionsForClient(doc, 'claude-code');
  assert.deepEqual(forClaude.warnings, []);
  assert.match(forClaude.text, /Use CLI flags/);
  assert.match(forClaude.text, /Skip for Gemini/);
  assert.match(forClaude.text, /Example stays untouched/);

  const forAntigravity = filterInstructionsForClient(doc, 'antigravity');
  assert.deepEqual(forAntigravity.warnings, []);
  assert.doesNotMatch(forAntigravity.text, /Use CLI flags/);
  assert.doesNotMatch(forAntigravity.text, /Skip for Gemini/);
  assert.match(forAntigravity.text, /Example stays untouched/);

  const bad = [
    '<!-- onesetup:only  -->',
    'Kept empty.',
    '<!-- onesetup:end-only -->',
    '<!-- onesetup:exclude bogus-tool -->',
    'Kept unknown.',
    '<!-- onesetup:end-exclude -->',
    '<!-- onesetup:end-only -->',
    '~~~md',
    '<!-- onesetup:only bogus -->',
    '~~~',
    '<!-- onesetup:only codex -->',
    'Trailing.',
  ].join('\n');
  const res = filterInstructionsForClient(bad, 'claude-code');
  assert.match(res.text, /Kept empty\./);
  assert.match(res.text, /Kept unknown\./);
  assert.equal(res.warnings.length, 4);
  assert.match(res.warnings[0]!, /no client IDs/);
  assert.match(res.warnings[1]!, /Unknown client ID/);
  assert.match(res.warnings[2]!, /without a matching opening block/);
  assert.match(res.warnings[3]!, /Unclosed/);
});

test('detectForeignPersona catches rival agent identities while allowing native and generic prompts', () => {
  const hermesLine = 'You are Hermes Agent, an intelligent AI assistant created by Nous Research.';
  assert.match(detectForeignPersona(hermesLine, 'antigravity') ?? '', /Hermes Agent/i);
  assert.match(detectForeignPersona('Your name is OpenClaw.', 'codex') ?? '', /OpenClaw/i);
  assert.match(detectForeignPersona('Agent name: Hermes', 'opencode') ?? '', /Hermes/i);
  assert.match(detectForeignPersona('An assistant created by Anthropic.', 'antigravity') ?? '', /Anthropic/i);
  assert.equal(detectForeignPersona('An assistant created by Google DeepMind.', 'antigravity'), null);
  assert.equal(detectForeignPersona('You are Claude Code, an AI coding assistant.', 'claude-code'), null);
  assert.match(detectForeignPersona('You are Claude Code, an AI coding assistant.', 'codex') ?? '', /Claude Code/i);
  assert.match(detectForeignPersona(hermesLine, 'opencode') ?? '', /Hermes Agent/i);
  assert.equal(detectForeignPersona('You are a senior TypeScript engineer.', 'antigravity'), null);
  assert.equal(detectForeignPersona('Name: Ada', 'antigravity'), null);
  assert.equal(detectForeignPersona(`<!-- ${hermesLine} -->\n\`\`\`\n${hermesLine}\n\`\`\``, 'antigravity'), null);
  assert.equal(detectForeignPersona(hermesLine, 'hermes'), null);
  assert.equal(detectForeignPersona(hermesLine, 'openclaw'), null);
});

test('stripForeignPersona removes rival identity sentences across all 9 coding tools while preserving shared tone', () => {
  const sample = [
    'You are Hermes Agent, an intelligent AI assistant created by Nous Research. Keep answers concise and direct.',
    'Your name is OpenClaw.',
    'You are Claude Code, an AI coding assistant.',
    'You are a senior TypeScript engineer.',
    'Name: Ada',
    '```md',
    'You are Hermes Agent, an intelligent AI assistant created by Nous Research.',
    '```',
  ].join('\n');

  const codingTools = CLIENT_IDS.filter((id) => CLIENT_SPECS[id].personaSensitive);
  assert.equal(codingTools.length, 9);

  for (const client of codingTools) {
    const res = stripForeignPersona(sample, client);
    assert.match(res.text, /Keep answers concise and direct\./);
    assert.match(res.text, /You are a senior TypeScript engineer\./);
    assert.match(res.text, /Name: Ada/);
    assert.doesNotMatch(res.text.split('```')[0]!, /Hermes Agent/);
    assert.doesNotMatch(res.text.split('```')[0]!, /OpenClaw/);
    if (client === 'claude-code') {
      assert.match(res.text, /You are Claude Code/);
    } else {
      assert.doesNotMatch(res.text.split('```')[0]!, /Claude Code/);
    }
    assert.match(res.text, /```md\nYou are Hermes Agent/);
    assert.equal(detectForeignPersona(res.text, client), null);
  }

  // Personal frameworks keep their persona intact.
  for (const client of ['hermes', 'openclaw', 'claude-desktop'] as const) {
    const res = stripForeignPersona(sample, client);
    assert.equal(res.text, sample);
    assert.deepEqual(res.stripped, []);
  }
});

test('stripForeignPersona drops orphaned Imported from headings when all content lines are stripped', () => {
  const doc = [
    '# Rules',
    '',
    'Always run tests.',
    '',
    '## Imported from ~/.hermes/SOUL.md',
    '',
    'You are Hermes Agent, an intelligent AI assistant created by Nous Research.',
    '',
    '## Imported from ~/.agents/USER.md',
    '',
    'Prefers TypeScript.',
  ].join('\n');

  const res = stripForeignPersona(doc, 'antigravity');
  assert.doesNotMatch(res.text, /Imported from ~\/\.hermes\/SOUL\.md/);
  assert.doesNotMatch(res.text, /Hermes Agent/);
  assert.match(res.text, /## Imported from ~\/\.agents\/USER\.md/);
  assert.match(res.text, /Prefers TypeScript\./);
  assert.equal(detectForeignPersona(res.text, 'antigravity'), null);
});

test('prepareInstructionsForClient honors sanitizePersona: false opt-out', () => {
  const raw = 'You are Hermes Agent, an intelligent AI assistant created by Nous Research.\n<!-- onesetup:only antigravity -->\nAG tip.\n<!-- onesetup:end-only -->';
  const stripped = prepareInstructionsForClient(raw, 'antigravity');
  assert.equal(stripped.text, 'AG tip.');
  assert.equal(stripped.stripped.length, 1);

  const kept = prepareInstructionsForClient(raw, 'antigravity', { sanitizePersona: false });
  assert.match(kept.text, /Hermes Agent/);
  assert.match(kept.text, /AG tip\./);
  assert.deepEqual(kept.stripped, []);
});

test('lintRenderedRules reports persona overrides and Windsurf/advisory size limits', () => {
  const clean = lintRenderedRules({ clientId: 'claude-code', text: '# Rules\n\nKeep it concise.\n' });
  assert.deepEqual(clean, []);

  const persona = lintRenderedRules({
    clientId: 'antigravity',
    text: 'You are Hermes Agent, an intelligent AI assistant created by Nous Research.',
  });
  assert.equal(persona.length, 1);
  assert.equal(persona[0]?.rule, 'persona-override');
  assert.equal(persona[0]?.severity, 'medium');
  assert.equal(persona[0]?.syncWarning, true);

  const windsurfLong = lintRenderedRules({ clientId: 'windsurf', text: 'x'.repeat(6_001) });
  assert.equal(windsurfLong[0]?.rule, 'rule-size-limit');
  assert.equal(windsurfLong[0]?.severity, 'medium');
  assert.equal(windsurfLong[0]?.syncWarning, true);

  const advisoryLong = lintRenderedRules({ clientId: 'claude-code', text: 'x'.repeat(32_001) });
  assert.equal(advisoryLong[0]?.rule, 'rule-size-limit');
  assert.equal(advisoryLong[0]?.severity, 'low');
  assert.equal(advisoryLong[0]?.syncWarning, false);
});
