// 皮肤/外观的运行时状态。唯一事实源是 <html> 上的 data-skin / data-theme 属性；localStorage 只负责"刷新后还记得"。
// 这里不另存一份 state（另存就会和属性漂移）。
// 为什么用 useSyncExternalStore 而不是 useState：属性可能在 React 之外被改（index.html 里的首屏脚本、多标签页同步），
// 外部 store 能让 React 跟着属性走，而不是让属性跟着 React 走。
import { useSyncExternalStore } from 'react';

export type Skin = 'one' | 'two';
export type Theme = 'light' | 'dark';

export const SKIN_KEY = 'atoms:skin';
export const THEME_KEY = 'atoms:theme';
const SKINS: readonly string[] = ['one', 'two'];
const THEMES: readonly string[] = ['light', 'dark'];

// 读不到 / 值不在白名单 → 回默认，不抛（隐私模式、旧版本残留的脏值都走这里）。
function read(key: string, allowed: readonly string[]): string {
  try {
    const v = localStorage.getItem(key);
    return v && allowed.includes(v) ? v : allowed[0];
  } catch {
    return allowed[0];
  }
}
// 事实源是属性；属性缺失时（理论上只有首屏脚本被禁）才回退到 storage。
function current(attr: 'skin' | 'theme', allowed: readonly string[]): string {
  const v = document.documentElement.getAttribute('data-' + attr);
  return v && allowed.includes(v) ? v : read(attr === 'skin' ? SKIN_KEY : THEME_KEY, allowed);
}

export const getSkin = (): Skin => current('skin', SKINS) as Skin;
export const getTheme = (): Theme => current('theme', THEMES) as Theme;

const listeners = new Set<() => void>();
function apply(key: string, attr: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* 存不进去也照常切换，只是刷新后不记住 */ }
  document.documentElement.setAttribute(attr, value);
  listeners.forEach((l) => l());
}

export function setSkin(skin: Skin) { apply(SKIN_KEY, 'data-skin', skin); }
export function setTheme(theme: Theme) { apply(THEME_KEY, 'data-theme', theme); }
export function toggleTheme() { setTheme(getTheme() === 'dark' ? 'light' : 'dark'); }

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useTheme(): { skin: Skin; theme: Theme } {
  // 快照函数显式标注返回类型：否则 TS 会把 getSkin 的引用拓宽成 () => string，联合类型就丢了。
  const skin: Skin = useSyncExternalStore(subscribe, (): Skin => getSkin(), (): Skin => 'one');
  const theme: Theme = useSyncExternalStore(subscribe, (): Theme => getTheme(), (): Theme => 'light');
  return { skin, theme };
}
