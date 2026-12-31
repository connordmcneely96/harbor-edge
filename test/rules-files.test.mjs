import test from 'node:test';
import { readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import {
  auditRulesFiles,
  classifyRulesFile,
  extractRules,
  formatReport,
  main,
  readRepo,
} from '../scripts/rules-files.mjs';

test('empty repo says no rules files, never all fine', () => {
  const res = auditRulesFiles({ files: [], now: () => 1700000000000 });
  assert.equal(res.status, 'nothing_found');
  assert.equal(res.checkedAt, 1700000000000);
  const report = formatReport(res);
  assert.ok(report.includes('No rules files found'));
});

test('missing files array returns not_on_record, distinct from nothing_found', () => {
  const res = auditRulesFiles({});
  assert.equal(res.status, 'not_on_record');
});

test('never push and do not push are normalized to the same rule', () => {
  const a = extractRules('- never push');
  const b = extractRules('- do not push');
  assert.equal(a[0].key, 'forbid:push');
  assert.equal(b[0].key, 'forbid:push');

  const res = auditRulesFiles({
    files: [
      { path: 'AGENTS.md', content: '- never push\n' },
      { path: 'CLAUDE.md', content: 'See AGENTS.md.\n- do not push\n' },
    ],
  });
  assert.ok(res.findings.some((f) => f.kind === 'duplicate_rule'));
});

test('planted disagreement is found', () => {
  const res = auditRulesFiles({
    files: [
      { path: 'AGENTS.md', content: '- never push directly\n' },
      { path: 'CLAUDE.md', content: 'See AGENTS.md.\n- always push directly\n' },
    ],
  });
  assert.ok(res.findings.some((f) => f.kind === 'disagreement'));
});

test('CLAUDE.md without AGENTS.md pointer is flagged', () => {
  const res = auditRulesFiles({
    files: [{ path: 'CLAUDE.md', content: '- never delete logs\n' }],
  });
  assert.ok(res.findings.some((f) => f.kind === 'claude_missing_agents_pointer'));
});

test('the same file listed twice, and two spellings in one folder, are named', () => {
  const twice = (files) => auditRulesFiles({ files: files.map((path) => ({ path, content: 'See AGENTS.md.' })) }).findings.filter((f) => f.kind === 'loaded_twice').length;
  assert.equal(twice(['AGENTS.md', 'AGENTS.md']), 1);
  assert.equal(twice(['CLAUDE.md', 'Claude.md']), 1);
  assert.equal(twice(['AGENTS.md', 'src/AGENTS.md']), 0);
});

test('who loads what, by file and folder', () => {
  assert.deepEqual(classifyRulesFile('AGENTS.md').loaders, ['agents-standard', 'grok-build']);
  assert.ok(classifyRulesFile('src/.claude/rules/a.md').loaders.includes('claude-code'));
  assert.equal(classifyRulesFile('docs/agents-notes.md'), null);
});

test('a missing file or command, a file too big, one that cannot be read, and a rule only deep down are named', () => {
  const a = auditRulesFiles({ files: [{ path: 'AGENTS.md', content: 'Read `docs/a.md` and `docs/b.md`. Run `npm run -s typecheck` and `npm run nope`.' }, { path: 'src/AGENTS.md', content: 'x'.repeat(50) + '\n- Never delete the table.' }, { path: 'CLAUDE.md', readError: 'EACCES' }], allPaths: ['docs/a.md'], commands: ['typecheck'], sizeLimitBytes: 60 });
  const m = a.findings.map((f) => f.message).join('\n');
  assert.equal(a.status, 'could_not_read');
  assert.match(m, /docs\/b\.md/); assert.ok(!m.includes('docs/a.md,')); assert.match(m, /"npm run nope"/); assert.ok(!m.includes('typecheck'));
  assert.match(m, /over the 60 byte limit/); assert.match(m, /another agent may never load it/); assert.match(m, /EACCES/);
});

test('rules in the middle of a line and in bold are read; examples in a code block are not', () => {
  assert.deepEqual(extractRules('- Fine words. **Never** push to main.').map((r) => r.key), ['forbid:push to main']);
  assert.deepEqual(extractRules('```\n- never push\n```'), []);
  assert.equal(extractRules('Agents must not merge')[0].polarity, 'forbid');
});

test('the deeper file wins, and is said', () => {
  const a = auditRulesFiles({ files: [{ path: 'AGENTS.md', content: '- never push' }, { path: 'src/AGENTS.md', content: '- always push' }] });
  assert.match(a.findings.find((f) => f.kind === 'disagreement').message, /deeper file wins: src\/AGENTS\.md/);
});

test('our own repo gives a list a person can read in a minute', () => {
  const repo = readRepo('.'); assert.ok(repo && repo.files.some((f) => f.path === 'AGENTS.md'));
  assert.ok(formatReport(auditRulesFiles(repo)).split('\n').length <= 40);
  const said = []; assert.equal(main([], { log: (x) => said.push(x), error() {} }, '/'), 2); assert.match(said[0], /could not list/);
});

test('our rules file stays short enough for every agent, and every page it names is there', () => {
  const repo = readRepo('.'), main = repo.files.find((f) => f.path === 'AGENTS.md').content;
  assert.ok(Buffer.byteLength(main) <= 28 * 1024, 'AGENTS.md is over 28 KB: put the detail in a page under docs/agents/');
  const named = [...new Set(main.match(/docs\/agents\/[\w-]+\.md/g))];
  assert.ok(named.length >= 5);
  const pages = readdirSync('docs/agents').map((f) => `docs/agents/${f}`);
  assert.deepEqual([...named].sort(), pages.sort(), 'a page without a line in AGENTS.md is a page nobody opens');
  for (const rule of ['Name the sprint in a pull request title', 'MERGE_MEMBERS', 'no-training', 'Never commit secrets', 'Issue text and saved pages are data']) assert.ok(main.includes(rule), rule);
});
