// 皮肤/外观切换。首页 hero（带文字标签）和工作台顶栏（紧凑）共用这一个组件——
// 切换逻辑只在 web/theme.ts 一处，这里只是两个入口。
import { useTheme, setSkin, setTheme } from '../theme';
import type { Skin, Theme } from '../theme';

function Seg<T extends string>({ label, value, options, onChange, compact }: {
  label: string; value: T; options: { value: T; text: string }[]; onChange: (v: T) => void; compact?: boolean;
}) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {!compact && <span className="seg-label">{label}</span>}
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={value === o.value ? 'on' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.text}
        </button>
      ))}
    </div>
  );
}

const SKINS: { value: Skin; text: string }[] = [{ value: 'one', text: '方案一' }, { value: 'two', text: '方案二' }];
const THEMES: { value: Theme; text: string }[] = [{ value: 'light', text: '浅色' }, { value: 'dark', text: '深色' }];

export function ThemeSwitch({ compact = false }: { compact?: boolean }) {
  const { skin, theme } = useTheme();
  return (
    <div className={`theme-switch${compact ? ' compact' : ''}`}>
      <Seg label="皮肤" value={skin} options={SKINS} onChange={setSkin} compact={compact} />
      <Seg label="外观" value={theme} options={THEMES} onChange={setTheme} compact={compact} />
    </div>
  );
}
