/**
 * The one definition of how an invalid control looks: a red border and ring
 * driven by `aria-invalid="true"`, with the focus ring turning red too. Colours
 * come from the `destructive` token. Spread it into any control's classes; the
 * form code only has to set the attribute.
 */
export const INVALID_CLASSES =
  'aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-destructive aria-[invalid=true]:focus-visible:ring-2 aria-[invalid=true]:focus-visible:ring-destructive';
