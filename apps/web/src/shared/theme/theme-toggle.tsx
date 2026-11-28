import { Moon, Sun } from 'lucide-react';
import type { JSX } from 'react';
import { Button } from '../ui/button';
import { useTheme } from './theme-provider';

/**
 * Light/dark toggle. The accessible name states what the click will do, and
 * the choice is persisted by the provider.
 */
export function ThemeToggle(): JSX.Element {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';
  const label = isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro';

  return (
    <Button variant="ghost" size="icon" onClick={toggleTheme} aria-label={label} title={label}>
      {isDark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
    </Button>
  );
}
