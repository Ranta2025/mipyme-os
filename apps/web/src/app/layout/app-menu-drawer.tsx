import { Menu } from 'lucide-react';
import { useState, type JSX } from 'react';
import { Button } from '../../shared/ui/button';
import { Drawer, DrawerContent, DrawerTrigger } from '../../shared/ui/drawer';
import { AppNav } from './app-nav';

/**
 * Mobile navigation: the same menu as the desktop sidebar, inside a Radix
 * drawer with focus trap, overlay dismissal and Escape to close.
 */
export function AppMenuDrawer(): JSX.Element {
  const [open, setOpen] = useState(false);

  return (
    <Drawer open={open} onOpenChange={setOpen}>
      <DrawerTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Abrir menú" className="lg:hidden">
          <Menu aria-hidden="true" />
        </Button>
      </DrawerTrigger>
      <DrawerContent title="Menú" description="Navegación principal de MiPyME OS">
        <nav aria-label="Menú principal">
          <AppNav onNavigate={() => setOpen(false)} />
        </nav>
      </DrawerContent>
    </Drawer>
  );
}
