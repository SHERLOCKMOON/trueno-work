// web/brand.ts — 品牌文案单一来源（hero / footer 都从这里取，改文案只动这一处）
export const BRAND = 'TruenoWork';
/** hero 大标题的两截（后半截淡色）。拆分点由品牌决定，不由字符串长度猜。 */
export const BRAND_PARTS: readonly [string, string] = ['Trueno', 'Work'];
// 一句承诺，不讲机制：用户关心的是"我能得到什么"，不是背后有几个角色在跑
export const TAGLINE = '说一句，应用就出来了';
export const FOOTER = {
  line: `© ${new Date().getFullYear()} TruenoWork · 用一句话描述，得到能用的应用`,
  // 置空字符串时 footer 不渲染链接
  repoUrl: 'https://gitee.com/monthly_cutoff/trueno_work',
};
