// Renders the coverage tables of docs/zpl-coverage.md and the README block from
// the command catalog (packages/core/src/catalog/commands.json), so the docs and
// the app cannot disagree. Prose outside the markers stays hand-written.
//
//   node scripts/gen-coverage.mjs          # rewrite both files
//   node scripts/gen-coverage.mjs --check  # fail if either is stale vs the catalog
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPABILITIES, commandId, commandIds, readCatalog } from './catalog.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DOC = join(ROOT, 'docs', 'zpl-coverage.md');
const README = join(ROOT, 'README.md');
const SRC_ROOTS = [join(ROOT, 'src'), join(ROOT, 'packages', 'core', 'src')];
const MARK = { yes: '[x]', planned: '[~]', no: '[ ]' };
const CAPABILITY_LABEL = { web: 'Web', desktop: 'Desktop', server: 'Server' };

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

const capabilityHeader = (lead) => [`| ${lead} | ${CAPABILITIES.map((cap) => CAPABILITY_LABEL[cap]).join(' | ')} |`, `|${lead.split('|').map(() => '---').join('|')}|${CAPABILITIES.map(() => ':-:').join('|')}|`];

function renderDocTables(catalog) {
  const out = [];
  for (const section of catalog.sections) {
    out.push(`## ${section.name}`, '');
    if (section.intro) out.push(...section.intro, '');
    out.push(...capabilityHeader('Command | Name'));
    for (const entry of catalog.commands.filter((e) => e.section === section.name)) {
      const cell = commandIds(entry).map((id) => `\`${id}\``).join(' / ');
      out.push(`| ${cell} | ${entry.title} | ${CAPABILITIES.map((cap) => `\`${MARK[entry.support[cap]]}\``).join(' | ')} |`);
    }
    out.push('');
  }
  return out.join('\n');
}

const count = (entries, cap, level) => entries.filter((e) => e.support[cap] === level).length;

/** README summary of what the source keeps and what ZPLab reads of it. */
function readmeIntro(commands) {
  const total = commands.length;
  const web = count(commands, 'web', 'yes');
  const desktopExtra = count(commands, 'desktop', 'yes') - web;
  const planned = commands.filter((e) => e.support.desktop === 'planned').length;
  const printerBuilds = commands.every((e) => e.support.server === e.support.desktop) ? 'desktop and server' : 'desktop';
  return [
    'The **ZPL** panel accepts every ZPL II command.',
    'A command that ZPLab does not recognise stays in the source and exports as written.',
    '[Working with ZPL](#working-with-zpl) lists when it is dropped.',
    `ZPLab recognises ${web} of the ${total} commands in every build.`,
    desktopExtra ? `On ${printerBuilds}, ZPLab also recognises ${desktopExtra} more that need a connected printer.` : '',
    planned ? `Another ${planned} are planned.` : '',
    'See per-command coverage: [docs/zpl-coverage.md](docs/zpl-coverage.md).',
  ].filter(Boolean).join(' ');
}

/** Replace the lines between the coverage markers of `text`; both marker lines stay. */
function spliceCoverageBlock(text, block, fileForError) {
  const starts = [...text.matchAll(/^<!-- coverage:start.*$/gm)];
  const ends = [...text.matchAll(/^<!-- coverage:end -->$/gm)];
  if (starts.length !== 1 || ends.length !== 1 || starts[0].index > ends[0].index) {
    fail(`${fileForError} needs exactly one <!-- coverage:start --> line followed by one <!-- coverage:end --> line`);
  }
  const startLineEnd = starts[0].index + starts[0][0].length + 1;
  return text.slice(0, startLineEnd) + block + text.slice(ends[0].index);
}

/** Advisory only: web-supported commands with no literal anywhere in src/. */
function codeCrossCheck(catalog) {
  const files = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) files.push(p);
    }
  }
  SRC_ROOTS.forEach(walk);
  const haystack = files.map((f) => readFileSync(f, 'utf8')).join('\n');
  const missing = catalog.commands.filter((e) => e.support.web === 'yes' && !haystack.includes(commandId(e))).map(commandId);
  if (missing.length) {
    console.warn(`Advisory: ${missing.length} web-supported command(s) have no literal in src/ (mapping may be indirect): ${[...new Set(missing)].sort().join(', ')}`);
  }
}

let catalog;
try {
  catalog = readCatalog();
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
// A Windows checkout carries CRLF; git normalises on commit, so compare on LF.
const lf = (s) => s.replace(/\r\n?/g, '\n');
const targets = [
  { file: DOC, current: lf(readFileSync(DOC, 'utf8')), block: renderDocTables(catalog) },
  { file: README, current: lf(readFileSync(README, 'utf8')), block: `${readmeIntro(catalog.commands)}\n` },
].map((target) => ({ ...target, next: spliceCoverageBlock(target.current, target.block, target.file) }));

codeCrossCheck(catalog);
if (process.argv.includes('--check')) {
  const stale = targets.filter((target) => target.next !== target.current).map((target) => target.file);
  if (stale.length) fail(`stale vs the command catalog, run \`pnpm coverage:gen\`: ${stale.join(', ')}`);
  console.log('Coverage check passed: docs and README match the command catalog.');
} else {
  for (const target of targets) writeFileSync(target.file, target.next);
  console.log('Coverage tables rewritten from the catalog.');
}
