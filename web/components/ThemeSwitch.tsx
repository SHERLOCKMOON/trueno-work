// 主题切换：一个「主题」按钮 + 下拉菜单，四个组合（两套皮肤 × 明暗）各是一个选项，任意选。
// 首页 hero 和工作台顶栏（紧凑）共用这一个组件——两处入口变了规则只改这里。
// 为什么是一个菜单而不是"皮肤""外观"两个分段控件：用户要的不是"两个独立开关"，是"在四种搭配里挑一种"。
// 为什么不用 JS 算组合：四个选项写死在一张表里，用户能选到什么一眼可见；表变了菜单跟着变。
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { setLook, useTheme, type Skin, type Theme } from '../theme';

type Look = { skin: Skin; theme: Theme; name: string };

// 四个组合。顺序 = 菜单里的顺序（同皮肤相邻、浅色在前）。
const LOOKS: readonly Look[] = [
  { skin: 'one', theme: 'light', name: '方案一 · 浅色' },
  { skin: 'one', theme: 'dark', name: '方案一 · 深色' },
  { skin: 'two', theme: 'light', name: '方案二 · 浅色' },
  { skin: 'two', theme: 'dark', name: '方案二 · 深色' },
];

export function ThemeSwitch({ compact = false }: { compact?: boolean }) {
  const { skin, theme } = useTheme();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  // 打开时：点外面关闭；Esc 关闭并把焦点还给按钮。
  // 用 pointerdown 而不是 click：click 要等松开才触发，菜单项的 click 会先于它跑完，关闭时机就乱了。
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setOpen(false);
      btnRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // 焦点离开整个控件（Tab 走了）就收起，不让菜单悬在页面上。
  const onBlur = (e: React.FocusEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
  };

  // 打开菜单时焦点落到当前选项上：键盘用户按 Enter 打开，↑↓ 就能在四个组合里走。
  useEffect(() => {
    if (open) (menuRef.current?.querySelector<HTMLElement>('.theme-option.on') ?? menuRef.current?.querySelector<HTMLElement>('.theme-option'))?.focus();
  }, [open]);

  const pick = (look: Look) => {
    setLook(look.skin, look.theme);
    setOpen(false);
    btnRef.current?.focus();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('.theme-option') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = (i + 1) % items.length;
    else if (e.key === 'ArrowUp') next = (i - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    items[next]?.focus();
  };

  const currentName = LOOKS.find((l) => l.skin === skin && l.theme === theme)?.name ?? '';

  return (
    <div className={`theme-switch${compact ? ' compact' : ''}`} ref={rootRef} onBlur={onBlur}>
      <button
        type="button"
        className="theme-btn"
        ref={btnRef}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`主题：${currentName}`}
        title={compact ? currentName : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        主题<span className="theme-btn-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="theme-menu" role="menu" id={menuId} aria-label="主题" ref={menuRef} onKeyDown={onMenuKey}>
          {LOOKS.map((look) => {
            const on = look.skin === skin && look.theme === theme;
            return (
              <button
                key={look.skin + look.theme}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                className={`theme-option${on ? ' on' : ''}`}
                onClick={() => pick(look)}
              >
                {/* 色样自己带 data-skin / data-theme：直接命中 styles.css 顶部对应的令牌块，拿到那个组合的 --bg/--ink/--accent（见 .theme-swatch 注释）。 */}
                <span className="theme-swatch" data-skin={look.skin} data-theme={look.theme} aria-hidden="true" />
                <span className="theme-option-name">{look.name}</span>
                <span className="theme-option-check" aria-hidden="true">{on ? '✓' : ''}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
