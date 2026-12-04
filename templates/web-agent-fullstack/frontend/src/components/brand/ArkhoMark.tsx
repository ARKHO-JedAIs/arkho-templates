import { useId } from 'react';
import { cn } from '@/lib/utils';

/**
 * ARKHO's own mark: three round drops joined by a thin neck. Its colours are the
 * company's and do not follow the project's theme, which is why they are not tokens.
 */
const NAVY = '#2E3D55';

/** Centre of each drop in the mark's own 245 x 356 box; every drop has radius 67. */
const DROPS = [
  { x: 67, y: 67, className: 'arkho-drop-a' },
  { x: 67, y: 289, className: 'arkho-drop-b' },
  { x: 178, y: 178, className: 'arkho-drop-c' },
] as const;

export type ArkhoMarkState =
  /** Quiet, as in a finished message. */
  | 'still'
  /** The drops breathe slowly: the empty chat. */
  | 'idle'
  /** The drops swirl around: the agent is working on an answer. */
  | 'busy';

interface ArkhoMarkProps {
  /** Height in pixels of the mark itself (or of the tile, with `tile`). */
  size?: number;
  state?: ArkhoMarkState;
  /** Centres the mark in a square box of `size`, so marks of different sizes line up. */
  tile?: boolean;
  className?: string;
}

/**
 * The mark, drawn with a "gooey" filter: the drops are blurred and then sharpened
 * again, so when they move they stretch toward each other and let go like liquid.
 * Decorative: the text next to it says what it is.
 */
export function ArkhoMark({ size = 32, state = 'still', tile = false, className }: ArkhoMarkProps) {
  const filter = `arkho-goo-${useId().replace(/:/g, '')}`;
  const mark = (
    <svg
      viewBox='0 0 245 356'
      aria-hidden
      focusable='false'
      className={cn('arkho-mark', `arkho-mark-${state}`)}
      style={{ height: tile ? '78%' : size, width: 'auto', overflow: 'visible' }}
    >
      <defs>
        <filter id={filter} x='-80' y='-80' width='405' height='516' filterUnits='userSpaceOnUse'>
          <feGaussianBlur in='SourceGraphic' stdDeviation='22' result='blur' />
          <feColorMatrix
            in='blur'
            mode='matrix'
            values='1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 30 -13'
          />
        </filter>
      </defs>
      <g filter={`url(#${filter})`} fill={NAVY}>
        <g>
          {DROPS.map(drop => (
            <circle
              key={drop.className}
              className={drop.className}
              cx={drop.x}
              cy={drop.y}
              r={67}
            />
          ))}
        </g>
      </g>
    </svg>
  );

  if (!tile) return <span className={cn('inline-flex shrink-0', className)}>{mark}</span>;
  return (
    <span
      aria-hidden
      className={cn('inline-flex shrink-0 items-center justify-center', className)}
      style={{ height: size, width: size }}
    >
      {mark}
    </span>
  );
}
