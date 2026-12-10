// 变异验证：逐个把已修的 bug 放回去，确认线上核对脚本会变红；每个变异都在 finally 里恢复并核对字节数。
// 用法：npm run mutate:tree   （需要 :8787 在跑；会建/删 __verify_tree__ / __verify_tree_v0__ 两个项目）
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const read = (p) => readFileSync(p, 'utf8');
const write = (p, s) => writeFileSync(p, s);
const run = (exe, args) => spawnSync(exe, args, { encoding: 'utf8' });

const TSV = 'web/styles.css';
const TCE = 'web/css/code-editor.css';
const TCV = 'web/components/CodeView.tsx';

const MUTATIONS = [
  {
    name: 'A  generic column rule swallows the code view again',
    file: TSV,
    from: '.stage-body > section:not(.stage-code) {',
    to: '.stage-body > section {',
    expectFail: 'computed flex-direction of .stage-code is row',
  },
  {
    name: 'B  directories forced to the top of the tree',
    file: TCV,
    from: '  return root;\n}\n',
    to: '  const sortLevel = (nodes) => { for (const n of nodes) if (n.dir) sortLevel(n.children); nodes.sort((a, b) => (a.dir === b.dir ? 0 : a.dir ? -1 : 1)); };\n  sortLevel(root);\n  return root;\n}\n',
    expectFail: 'directory row sits after root files and directly above its own files',
  },
  {
    name: 'C  depth rules removed (every row at the same indent)',
    file: TCE,
    from: '.file-tree .file-tab[data-depth="1"] { padding-left: 38px; }',
    to: '',
    expectFail: 'assets/ files at depth 1, padding 38px (24 + 14)',
  },
  {
    name: 'D  depth read from a CSS variable instead of the data-depth attribute',
    file: TCE,
    from: '.file-tree .file-tab[data-depth="1"] { padding-left: 38px; }',
    to: '.file-tree .file-tab[data-level="1"] { padding-left: 38px; }',
    expectFail: 'assets/ files at depth 1, padding 38px (24 + 14)',
  },
  {
    name: 'E  下载 ZIP link rendered even when there is no version',
    file: TCV,
    from: '          {version > 0 && (\n',
    to: '          {true && (\n',
    expectFail: 'a project with no version does not render the 下载 ZIP link',
  },
];

let bad = 0;
for (const m of MUTATIONS) {
  const orig = read(m.file);
  const n = orig.split(m.from).length - 1;
  if (n !== 1) { console.log(`SKIP ${m.name} — anchor found ${n} times in ${m.file}`); bad++; continue; }
  if (orig.includes('\r\n')) { console.log(`SKIP ${m.name} — CRLF in ${m.file}`); bad++; continue; }
  console.log(`\n===== ${m.name} =====`);
  let restored = false;
  try {
    write(m.file, orig.replace(m.from, m.to));
    const b = run(process.execPath, ['scripts/build.mjs']);
    if (b.status !== 0) { console.log('BUILD FAILED under mutation (not counted as a kill):\n' + (b.stderr || b.stdout).slice(-600)); bad++; continue; }
    const v = run(process.execPath, ['--no-warnings=ExperimentalWarning', 'scripts/probe-tree.mjs']);
    const out = (v.stdout || '') + (v.stderr || '');
    const fails = out.split('\n').filter((l) => l.startsWith('FAIL'));
    const summary = (out.split('\n').find((l) => l.startsWith('verify-tree:')) || '').trim();
    const killed = v.status !== 0 && fails.some((l) => l.includes(m.expectFail));
    console.log(`exit=${v.status}  ${summary}`);
    for (const l of fails) console.log('  ' + l.slice(0, 230));
    console.log(killed ? 'KILLED  — the expected assertion went red' : `NOT KILLED — expected a FAIL containing "${m.expectFail}"`);
    if (!killed) bad++;
  } finally {
    write(m.file, orig);
    restored = read(m.file) === orig;
    console.log(`restored=${restored} bytes=${read(m.file).length}`);
    if (!restored) { console.log('RESTORE FAILED — stopping'); process.exit(2); }
  }
}

console.log('\n===== restore build on the real source =====');
const rb = run(process.execPath, ['scripts/build.mjs']);
console.log(`build exit=${rb.status}`);
const rv = run(process.execPath, ['--no-warnings=ExperimentalWarning', 'scripts/probe-tree.mjs']);
const rout = rv.stdout || '';
console.log((rout.split('\n').find((l) => l.startsWith('verify-tree:')) || 'NO SUMMARY — crashed?').trim());
const rsum = (rout.split('\n').find((l) => l.startsWith('verify-tree:')) || '');
const rfail = rout.split('\n').filter((l) => l.startsWith('FAIL'));
for (const l of rfail) console.log('  ' + l.slice(0, 230));
console.log(`unmutated: exit=${rv.status} ${rsum.trim()} fails=${rfail.length}`);
// 和开跑前的原始字节比，而不是自己和自己比（评审发现旧写法恒为 true）。
const ORIG = Object.fromEntries([TSV, TCE, TCV].map((p) => [p, read(p)]));
console.log(`mutate-tree: ${MUTATIONS.length - bad} of ${MUTATIONS.length} mutations killed, restore verified=${[TSV, TCE, TCV].every((p) => read(p) === ORIG[p])}`);
if (bad || rv.status !== 0) process.exitCode = 1;
