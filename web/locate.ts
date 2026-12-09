// web/locate.ts — 把用户在预览里点中的元素，定位到源码的文件 + 行号。
//
// 为什么要它：选中元素之前只被送去给 agent（"[选中元素 …]" 前缀），用户自己看不到"我点的东西对应哪一行"。
// Atoms 式可视化编辑的基本盘是：点一下预览，右边代码跳过去。
//
// 为什么是确定性算法而不是问模型：定位是个可判定的问题（id/class/tag 就写在源码里），
// 让模型来猜一是慢（一次往返 ~1s）二是不可靠；更关键的是**它必须能说"我不知道"**——
// 猜一个看起来合理的行号比不定位更糟（用户会以为那就是源头，改了没效果然后不信任整个功能）。
//
// 为什么从 path 里解析 id/class 而不是让 iframe 多回字段：bootstrap 的 describe() 回的 path
// （"body > div.card > button#start"）里 id 和 class 原样都在，够用；不动 server 就少一处要同步的协议。
//
// 已知不做（都是诚实的"定位不到"，不是 bug）：
//  - 元素是 app.js 动态创建的 → index.html 里没有对应标签 → 'script-rendered'，提示去 app.js 找；
//  - 匹配到多个同分候选 → 'ambiguous'，不挑第一个；
//  - 模板字符串拼出来的标签、属性值里带 ">" 的写法 → 标签正则会数错，定位不到就当定位不到。

export type Picked = { path: string; tag: string; text: string; attrs?: string };

// 判别式用字面量 kind 而不是 file 是否为 null：file 的类型是 string，不是字面量，TS 不拿它做判别联合的收窄。
export type Location =
  | { kind: 'found'; file: string; line: number; endLine: number; how: string }
  | { kind: 'none'; reason: 'script-rendered' | 'ambiguous' | 'no-markup' };

/** 从 cssPath 的最后一段取 id / class / 序号。最后一段才是被点的元素自己，前面是祖先。 */
function lastSegment(path: string): { tag: string; id: string; classes: string[]; nth: number } {
  const seg = path.split(' > ').pop() ?? '';
  const tag = (seg.match(/^[a-z][\w-]*/i)?.[0] ?? '').toLowerCase();
  const id = seg.match(/#([\w-]+)/)?.[1] ?? '';
  const classes = [...seg.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const nth = Number(seg.match(/:nth-of-type\((\d+)\)/)?.[1] ?? 0) || 0;
  return { tag, id, classes, nth };
}

type OpenTag = { name: string; attrs: string; index: number; end: number; parent: number };

// 没有闭标签的元素（agent 生成的 HTML 里 <br> <img> <input> 常见），不压栈
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/**
 * 扫出所有开标签的位置和直接父元素。引号内的 ">" 不算标签结束（`<div data-x="a>b">`）；
 * 注释和 <script>/<style> 的正文整体跳过——里面的 "<" 不是标签。
 * parent = 直接父开标签在返回数组里的下标，根为 -1；栈不配对时 parent 置 -2（"不可信"），
 * 让序号裁决放弃而不是算错。
 */
function scanOpenTags(html: string): OpenTag[] {
  const out: OpenTag[] = [];
  const stack: number[] = [];
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) { i = html.indexOf('-->', lt) < 0 ? n : html.indexOf('-->', lt) + 3; continue; }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) { i = html.indexOf('>', lt) < 0 ? n : html.indexOf('>', lt) + 1; continue; }
    if (html.startsWith('</', lt)) {
      // 闭标签：弹栈到最近同名开标签；找不到就当孤闭标签忽略（不影响已有的 parent）
      const m = /^<\/([a-z][\w:-]*)/.exec(html.slice(lt, lt + 64));
      // 手写倒序查找而不是 findLastIndex：项目编译目标是 es2022，没有 ES2023 的数组方法
      const want = m ? m[1].toLowerCase() : '';
      let at = -1;
      for (let k = stack.length - 1; k >= 0; k--) if (out[stack[k]].name === want) { at = k; break; }
      if (at >= 0) stack.length = at;
      i = html.indexOf('>', lt) < 0 ? n : html.indexOf('>', lt) + 1;
      continue;
    }
    const m = /^<([a-z][\w:-]*)/.exec(html.slice(lt, lt + 64));
    if (!m) { i = lt + 1; continue; }
    const name = m[1].toLowerCase();
    // 找标签结束：遇到不在引号里的 ">"
    let j = lt + m[0].length, q = '';
    while (j < n) {
      const c = html[j];
      if (q) { if (c === q) q = ''; }
      else if (c === '"' || c === "'") q = c;
      else if (c === '>') break;
      j++;
    }
    const end = j < n ? j + 1 : n;
    const selfClosing = html[end - 2] === '/';
    const idx = out.length;
    out.push({ name, attrs: html.slice(lt + m[0].length, Math.min(j, n)), index: lt, end, parent: stack.length ? stack[stack.length - 1] : -1 });
    // void 元素和自闭合没有正文；script/style 的正文跳过（里面的 "<div>" 是字符串，不是标签）
    if (name === 'script' || name === 'style') {
      const close = html.toLowerCase().indexOf('</' + name, end);
      i = close < 0 ? n : close;
      continue;
    }
    if (!selfClosing && !VOID.has(name)) stack.push(idx);
    i = end;
  }
  return out;
}

function lineOf(html: string, index: number) {
  let line = 1;
  for (let k = 0; k < index; k++) if (html.charCodeAt(k) === 10) line++;
  return line;
}

function attrValue(attrs: string, name: string): string {
  const m = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(attrs);
  return m ? (m[2] ?? m[3] ?? m[4] ?? '') : '';
}

/** 归一化文本：折叠空白，便于比较"渲染出的 innerText"和"源码里的文本节点"。 */
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * 定位。打分制：id 命中是最强证据（HTML 里 id 应唯一），class 交集次之，tag 再次。
 * 文本只做加分不做依据——渲染文本常由 JS 改写（innerText 含后代、隐藏元素不显示）。
 * 最高分必须唯一，否则按 ambiguous 处理。
 */
export function locateElement(files: Record<string, string>, picked: Picked): Location {
  const htmlFile = ['index.html'].find((f) => typeof files[f] === 'string');
  if (!htmlFile) return { kind: 'none', reason: 'no-markup' };
  const html = files[htmlFile];
  const { tag, id, classes, nth } = lastSegment(picked.path);
  const text = norm(picked.text ?? '');

  const tags = scanOpenTags(html);
  // 有 id 就只在同 id 的标签里找（通常 1 个）；否则在同名标签里找
  const pool = tags.filter((t) => (id ? attrValue(t.attrs, 'id') === id : t.name === tag));
  if (id && pool.length === 0) return { kind: 'none', reason: 'script-rendered' };
  if (!id && tag && !tags.some((t) => t.name === tag)) return { kind: 'none', reason: 'script-rendered' };

  const scored = pool.map((t) => {
    let score = 0;
    const why: string[] = [];
    if (id) { score += 8; why.push(`id="${id}"`); }
    const cls = attrValue(t.attrs, 'class').split(/\s+/).filter(Boolean);
    const hit = classes.filter((c) => cls.includes(c));
    if (hit.length) { score += 2 * hit.length + (cls.length && hit.length === cls.length ? 1 : 0); why.push(`class="${hit.join(' ')}"`); }
    if (t.name === tag) { score += 1; }
    if (text && text.length >= 2) {
      // 开标签之后的正文（到下一个标签之前）是否包含点中的文本
      const after = html.slice(t.end, Math.min(html.length, t.end + 400));
      const body = norm(after.split('<')[0] ?? '');
      if (body && (body.includes(text.slice(0, 24)) || text.includes(body.slice(0, 24)))) { score += 1; why.push('文本'); }
    }
    return { t, score, why };
  });

  if (scored.length === 0) return { kind: 'none', reason: 'script-rendered' };
  // "有证据" = id / class / 文本至少命中一项。只靠 tag 相同（点了某个裸 <div>，源码里 5 个 <div>）
  // 不算定位——那只是在同类里挑第一个。
  // 这里是 ambiguous 而不是 script-rendered：同 tag 的标签在源码里**有**，只是分不清是哪个；
  // "脚本生成的元素"是另一种情况（tag 在源码里根本不存在，见上）。
  const evidenced = scored.filter((s) => s.why.length > 0);
  if (evidenced.length === 0) return { kind: 'none', reason: 'ambiguous' };
  const best = Math.max(...evidenced.map((s) => s.score));
  let winners = evidenced.filter((s) => s.score === best);
  let tiebreak = '';
  if (winners.length > 1 && nth > 0) {
    // 平局裁决：path 里的 :nth-of-type(k) 是 bootstrap 从真实 DOM 算的，且只在同类兄弟 >1 时才写，
    // 所以 k 是精确信息。严格按"同一父元素下、同 tag、按文档序第 k 个"筛；筛完恰剩 1 个才采信。
    // 父是谁也要对：path 倒数第二段（main.app / #list / body）得和候选的父标签一致，
    // 否则两个不同容器里"各自的第 2 个"会被同时放过。
    // 它只在平局时启用、不加分：没有 class/id/文本证据的裸 <div> 仍不会靠序号定位。
    const parentSeg = picked.path.split(' > ').slice(-2)[0] ?? '';
    const parentSpec = parentSeg === 'body' ? null : lastSegment(parentSeg);
    const pick = winners.filter((s) => {
      if (s.t.parent < -1) return false;
      if (parentSpec === null) { if (s.t.parent !== -1) return false; }
      else {
        const p = tags[s.t.parent];
        if (!p || p.name !== parentSpec.tag) return false;
        if (parentSpec.id && attrValue(p.attrs, 'id') !== parentSpec.id) return false;
        const pcls = attrValue(p.attrs, 'class').split(/\s+/).filter(Boolean);
        if (parentSpec.classes.some((c) => !pcls.includes(c))) return false;
      }
      const sibs = tags.filter((t) => t.parent === s.t.parent && t.name === s.t.name && t.index <= s.t.index);
      return sibs.length === nth;
    });
    if (pick.length === 1) { winners = pick; tiebreak = ` + 同父第 ${nth} 个`; }
  }
  if (winners.length !== 1) return { kind: 'none', reason: 'ambiguous' };
  const w = winners[0];
  return { kind: 'found', file: htmlFile, line: lineOf(html, w.t.index), endLine: lineOf(html, w.t.end), how: (w.why.filter((x) => x !== '文本').join(' + ') || w.why[0]) + tiebreak };
}

/** chip / 提示用的短文案。定位不到时说清原因，不给一个假行号。 */
export function describeLocation(loc: Location): string {
  if (loc.kind === 'found') return `${loc.file}:${loc.line}`;
  if (loc.reason === 'script-rendered') return '脚本生成的元素 · 源码在 app.js';
  if (loc.reason === 'ambiguous') return '匹配到多处 · 未定位';
  return '没有可定位的 HTML';
}
