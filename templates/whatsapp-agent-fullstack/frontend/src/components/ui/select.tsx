import * as React from 'react';

import { cn } from '@/lib/utils';
import { INVALID_CLASSES } from './invalid';

/** A native `<select>` styled like `Input`, with the same invalid state. */
const Select = React.forwardRef<HTMLSelectElement, React.ComponentProps<'select'>>(
  ({ className, ...props }, ref) => (
    <select
      ref={ref}
      className={cn(
        'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        INVALID_CLASSES,
        className
      )}
      {...props}
    />
  )
);
Select.displayName = 'Select';

export { Select };
