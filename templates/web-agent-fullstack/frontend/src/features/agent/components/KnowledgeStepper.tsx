import { cn } from '@/lib/utils';
import { STEP_LABEL, STEP_ORDER, type KnowledgeStep, type Reachable } from '../knowledgeSteps';

interface Props {
  current: KnowledgeStep;
  reachable: Reachable;
  onSelect: (step: KnowledgeStep) => void;
}

/** The four steps of the module; only the ones that have something to show can be opened. */
export function KnowledgeStepper({ current, reachable, onSelect }: Props) {
  return (
    <nav aria-label='Pasos del conocimiento'>
      <ol className='flex flex-wrap items-center gap-2'>
        {STEP_ORDER.map((step, index) => {
          const active = step === current;
          const enabled = reachable[step];
          return (
            <li key={step} className='flex items-center gap-1'>
              <button
                type='button'
                disabled={!enabled}
                aria-current={active ? 'step' : undefined}
                onClick={() => onSelect(step)}
                className={cn(
                  'flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active
                    ? 'border-primary bg-primary/10 font-medium text-foreground'
                    : 'border-border text-muted-foreground',
                  enabled && !active && 'hover:text-foreground',
                  !enabled && 'cursor-not-allowed opacity-50'
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'flex h-5 w-5 items-center justify-center rounded-full text-xs',
                    active ? 'bg-primary text-primary-foreground' : 'bg-muted'
                  )}
                >
                  {index + 1}
                </span>
                {STEP_LABEL[step]}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
