// scripts/test-locate.mjs — web/locate.ts 的单元测试（无需浏览器、无需模型）。
// 用 tsc 把单文件转成临时 js 再 import：locate.ts 零依赖，这样测它不用起 vite。
// 跑法：node scripts/test-locate.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let pass = 0, fail = 0;
const check = (ok, name, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : '  ' + detail}`); };

const dir = mkdtempSync(join(tmpdir(), 'tw-locate-'));
try {
  cpSync('web/locate.ts', join(dir, 'locate.ts'));
  // stderr 必须透出来：吞掉的话 tsc 报类型错时只剩 "Command failed"，看不到是哪一行
  execFileSync(process.execPath, [join('node_modules', 'typescript', 'bin', 'tsc'), '--target', 'es2022', '--module', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck', '--outDir', join(dir, 'out'), join(dir, 'locate.ts')], { stdio: 'inherit' });
  const { locateElement: loc, describeLocation: desc } = await import(pathToFileURL(join(dir, 'out', 'locate.js')).href);

  const files = {
    'index.html': `<!doctype html>
<html lang="zh">
<head>
  <title>喝水打卡</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <!-- 注释里的 <div class="card"> 不该被算作标签 -->
  <main class="app">
    <h1>喝水打卡</h1>
    <p class="hint">今天喝了 <b id="n">0</b> 杯</p>
    <div id="first" class="card" data-note="a>b">
      <button id="add" class="btn primary">+1 杯</button>
      <button class="btn">撤销</button>
    </div>
    <div class="card">
      <button class="btn">重置</button>
    </div>
    <ul id="list"></ul>
    <script>
      // 模板字符串里的 <li class="row"> 是脚本生成的，不是标签
      const tpl = '<li class="row">x</li>';
    </script>
    <script src="app.js"></script>
  </main>
</body>
</html>`,
    'app.js': `list.innerHTML = items.map((x) => '<li class="row">' + x + '</li>').join('');`,
  };
  const F = () => files;
  const at = (path, extra = {}) => loc(F(), { path, tag: path.split(' > ').pop().match(/^[a-z]+/)[0], text: '', ...extra });

  // 1. id 定位（最强证据）→ 精确行
  let r = at('body > main.app > div.card > button#add', { text: '+1 杯' });
  check(r.kind === 'found' && r.file === 'index.html' && r.line === 13, 'id 命中 → index.html:13', JSON.stringify(r));

  // 2. 深层 id（祖先里也有 class）只看最后一段
  r = at('body > main.app > p.hint > b#n', { text: '0' });
  check(r.kind === 'found' && r.file === 'index.html' && r.line === 11, '嵌套 id → index.html:11', JSON.stringify(r));

  // 3. class + 文本把两个同 class 的按钮区分开
  r = at('body > main.app > div.card > button.btn', { text: '撤销' });
  check(r.kind === 'found' && r.file === 'index.html' && r.line === 14, 'class+文本 → index.html:14（不是 17 的同 class 按钮）', JSON.stringify(r));

  // 4. 属性值里带 ">" 的标签不把标签边界算错（第一个 .card 的开标签属性里带 ">"）
  // :nth-of-type(k) 只做**平局裁决**，不参与打分：两个 .card 同 class 同结构、打分并列时，
  // 用"同一父元素下同类兄弟里排第 k 个"筛，筛完恰剩 1 个才给行号。
  // 为什么当初否决过：怕"源码里第 n 个同分候选" ≠ "DOM 里同父的第 n 个同类兄弟"。现在改成严格按同父计数，
  // 这个等价关系就成立了（bootstrap 的 cssPath 只在同类兄弟 >1 时才写 nth-of-type，所以 k 是精确信息）。
  r = at('body > main.app > div.card:nth-of-type(1)', { text: '' });
  check(r.kind === 'found' && r.line === 12, ':nth-of-type(1) 平局裁决 → 第 12 行（第一个 .card）', JSON.stringify(r));
  r = at('body > main.app > div.card:nth-of-type(2)', { text: '' });
  check(r.kind === 'found' && r.line === 16, ':nth-of-type(2) 平局裁决 → 第 16 行（第二个 .card）', JSON.stringify(r));
  r = at('body > main.app > div.card:nth-of-type(5)', { text: '' });
  check(r.kind === 'none' && r.reason === 'ambiguous', ':nth-of-type 序号越界 → 不猜，ambiguous', JSON.stringify(r));
  // 4c. 只有 tag + 序号、没有任何 class/id/文本证据 → 仍不定位。序号本身不是证据（源码里裸 <div> 的个数不可靠）。
  r = at('body > main.app > div:nth-of-type(2)', { text: '' });
  check(r.kind === 'none' && r.reason === 'ambiguous', '只有 tag + 序号、无其他证据 → ambiguous（序号不是证据）', JSON.stringify(r));

  // 4b. 属性值里的 ">" 不把标签边界算错：给第一个卡片一个独有的 id 再定位
  r = at('body > main.app > div#first.card', { text: '' });
  check(r.file === 'index.html' && r.line === 12, '引号内的 > 不截断标签 → index.html:12', JSON.stringify(r));

  // 4d. 序号只在**同一父元素**下数：另一个父（section）里也有 .card，不该干扰 main 下的第 2 个 .card
  const files2 = { ...files, 'index.html': files['index.html'].replace('<ul id="list"></ul>', '<section><div class="card"><span>x</span></div><div class="card"><span>y</span></div></section><ul id="list"></ul>') };
  const loc2 = (path) => loc(files2, { path, tag: 'div', text: '' });
  r = loc2('body > main.app > div.card:nth-of-type(2)');
  check(r.kind === 'found' && r.line === 16, 'section 里也有两个 .card，仍按同父（main）计数 → 第 16 行', JSON.stringify(r));
  r = loc2('body > main.app > section > div.card:nth-of-type(2)');
  check(r.kind === 'found' && r.line === 19, 'section 下的第 2 个 .card → 第 19 行', JSON.stringify(r));


  // 5. 脚本生成的元素：#list 在 HTML 里存在（空容器），但 <li class="row"> 不存在
  r = at('body > main.app > ul#list > li.row:nth-of-type(2)', { text: '08:00 喝了一杯' });
  check(r.kind === 'none' && r.reason === 'script-rendered', '动态 <li> → script-rendered（不瞎指）', JSON.stringify(r));

  // 6. 两个同 class 同结构的卡片，没有任何区分证据 → ambiguous
  r = at('body > main.app > div.card', { text: '' });
  check(r.kind === 'none' && r.reason === 'ambiguous', '两个 .card 无区分证据 → ambiguous', JSON.stringify(r));

  // 7. 注释里的标签不被当成候选：注释里有一个 <div class="card">，若被算进去，第 6 条就有 3 个候选而非 2 个。
  //    这里用可区分的文本验证注释没干扰：找 "重置" 所在卡片
  r = at('body > main.app > div.card > button.btn', { text: '重置' });
  check(r.kind === 'found' && r.file === 'index.html' && r.line === 17, '注释/脚本正文里的标签不参与匹配 → index.html:17', JSON.stringify(r));

  // 8. 只有 tag、没有任何证据（源码里就一个 main）→ 仍应能定，因为唯一
  r = at('body > main.app', { text: '' });
  check(r.kind === 'found' && r.file === 'index.html' && r.line === 9, 'main.app → index.html:9', JSON.stringify(r));

  // 9. 没有 index.html
  r = loc({ 'app.js': 'x' }, { path: 'body > div', tag: 'div', text: '' });
  check(r.kind === 'none' && r.reason === 'no-markup', '没有 index.html → no-markup', JSON.stringify(r));

  // 10. 文案
  check(desc({ kind: 'found', file: 'index.html', line: 13, endLine: 13, how: 'id="add"' }) === 'index.html:13', 'describeLocation 行号格式');
  check(desc({ kind: 'none', reason: 'script-rendered' }) === '脚本生成的元素 · 源码在 app.js', 'describeLocation 脚本文案');

  console.log(`\n${pass}/${pass + fail} passed`);
  if (fail > 0) process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
