/*
 * A design-system-styled button that forwards its ref, for use as a DropdownMenu / Popover trigger.
 *
 * The vendored `Button` relies on React 19 ref-as-prop. This app runs React 18, so Radix can't attach its anchor
 * ref to `Button` and the menu renders off-screen. Use this as the child of `DropdownMenuTrigger` instead.
 */

import React from 'react';

import { buttonVariants, type ButtonAppearance, type ButtonVariant } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type MenuButtonProps = Omit<React.ComponentPropsWithoutRef<'button'>, 'color'> & {
  variant?: ButtonVariant;
  appearance?: ButtonAppearance;
  size?: 'sm' | 'md' | 'lg' | 'icon-sm' | 'icon-md' | 'icon-lg';
  leadingIcon?: React.ReactNode;
  trailingIcon?: React.ReactNode;
};

const MenuButton = React.forwardRef<HTMLButtonElement, MenuButtonProps>(function MenuButton(
  { variant = 'ghost', appearance = 'secondary', size = 'md', leadingIcon, trailingIcon, className, children, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      data-slot="button"
      data-variant={variant}
      data-appearance={appearance}
      data-size={size}
      className={cn(buttonVariants({ variant, appearance, size }), className)}
      {...props}
    >
      {leadingIcon ? (
        <span data-icon="inline-start" aria-hidden="true" className="inline-flex">
          {leadingIcon}
        </span>
      ) : null}
      {children}
      {trailingIcon ? (
        <span data-icon="inline-end" aria-hidden="true" className="inline-flex">
          {trailingIcon}
        </span>
      ) : null}
    </button>
  );
});

export default MenuButton;
