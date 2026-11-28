import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { JSX, ReactNode } from 'react';
import { Button } from './button';

/**
 * shadcn/ui-style drawer built on Radix Dialog: focus is trapped inside, the
 * overlay dismisses it, Escape closes it and the dialog is announced by its
 * title. Used by the mobile navigation.
 */
export const Drawer = Dialog.Root;
export const DrawerTrigger = Dialog.Trigger;
export const DrawerClose = Dialog.Close;

export interface DrawerContentProps {
  /** Visible drawer heading and accessible name of the dialog. */
  readonly title: string;
  /** Short description announced by screen readers. */
  readonly description: string;
  readonly children: ReactNode;
}

export function DrawerContent({ title, description, children }: DrawerContentProps): JSX.Element {
  return (
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
      <Dialog.Content className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-border bg-card text-card-foreground shadow-xl focus:outline-none">
        <div className="flex min-h-touch items-center justify-between gap-2 border-b border-border px-4 py-2">
          <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
          <Dialog.Close asChild>
            <Button variant="ghost" size="icon" aria-label="Cerrar menú">
              <X aria-hidden="true" />
            </Button>
          </Dialog.Close>
        </div>
        <Dialog.Description className="sr-only">{description}</Dialog.Description>
        <div className="flex-1 overflow-y-auto p-3">{children}</div>
      </Dialog.Content>
    </Dialog.Portal>
  );
}
