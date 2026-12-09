// web/brand.ts — 品牌文案的唯一来源。改名 / 改 slogan 只动这里，组件只引用。
// 为什么不用 index.html 里写死：title / topbar / hero / footer 四处出现，散写会漂移。
export const BRAND = 'TruenoWork';
/** hero 大标题的两截（后半截淡色）。拆分点由品牌决定，不由字符串长度猜。 */
export const BRAND_PARTS: readonly [string, string] = ['Trueno', 'Work'];
export const TAGLINE = '描述一个应用，看着它被一个虚拟团队搭出来：PM 梳理需求 → 架构师设计 → 工程师写代码 → QA 校验。';
export const FOOTER = {
  line: 'TruenoWork 是一个 agent 驱动的 vibe coding 平台：pi agent 内核 + DeepSeek 模型，对标 Atoms 的核心链路。',
  // 部署后由主 agent 填；空字符串时 footer 不渲染链接
  repoUrl: '',
};
