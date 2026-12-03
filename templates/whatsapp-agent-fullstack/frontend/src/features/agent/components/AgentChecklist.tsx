import { CircleCheck, CircleX } from 'lucide-react';
import { LIMITS, variableToken, variablesOf, type AgentConfig } from '../types';

export interface AgentRule {
  id: string;
  /** What is required, as the user reads it when it is met. */
  label: string;
  /** What to fix, shown when it is not met. */
  problem: string;
  ok: boolean;
}

/** Everything a configuration needs before it can be saved or published. */
export function agentRules(form: AgentConfig): AgentRule[] {
  const missing = variablesOf(form.instructions).filter(name => !form.parameters[name]?.trim());
  const messages = (
    [
      ['greeting', 'saludo'],
      ['refusal', 'mensaje fuera de tema'],
      ['handoffMessage', 'mensaje de derivación'],
    ] as const
  ).filter(([key]) => !form[key].trim());
  return [
    {
      id: 'business',
      label: 'Nombre del negocio',
      problem: 'El nombre del negocio es obligatorio.',
      ok: form.businessName.trim().length >= 2,
    },
    {
      id: 'instructions-min',
      label: `Instrucciones de al menos ${LIMITS.instructionsMin} caracteres`,
      problem: `Las instrucciones necesitan al menos ${LIMITS.instructionsMin} caracteres.`,
      ok: form.instructions.trim().length >= LIMITS.instructionsMin,
    },
    {
      id: 'instructions-max',
      label: `Instrucciones de hasta ${LIMITS.instructions.toLocaleString('es-CL')} caracteres`,
      problem: `Las instrucciones superan los ${LIMITS.instructions} caracteres.`,
      ok: form.instructions.length <= LIMITS.instructions,
    },
    {
      id: 'parameters',
      label: 'Cada parámetro usado tiene su valor',
      problem: `Falta el valor de ${missing.map(name => variableToken(name)).join(', ')} en Parámetros.`,
      ok: missing.length === 0,
    },
    {
      id: 'messages',
      label: 'Saludo, mensaje fuera de tema y de derivación',
      problem: messages.map(([, label]) => `Falta el ${label}.`).join(' '),
      ok: messages.length === 0,
    },
    {
      id: 'max-tokens',
      label: 'Largo máximo entre 256 y 8.192 tokens',
      problem: 'El largo máximo debe estar entre 256 y 8.192 tokens.',
      ok: form.model.maxTokens >= 256 && form.model.maxTokens <= 8192,
    },
  ];
}

/** The rules as a checklist, with an icon and a word for each state (never the colour alone). */
export function AgentChecklist({ rules }: { rules: readonly AgentRule[] }) {
  const failing = rules.filter(rule => !rule.ok).length;
  return (
    <section
      aria-labelledby='agent-checklist-title'
      className='rounded-2xl border border-border bg-card p-4'
    >
      <h2 id='agent-checklist-title' className='font-semibold text-foreground'>
        Antes de publicar
      </h2>
      <p className='mt-0.5 text-xs text-foreground-secondary' aria-live='polite'>
        {failing === 0
          ? 'Cumple todo lo necesario para publicar.'
          : `${failing} ${failing === 1 ? 'punto pendiente' : 'puntos pendientes'}.`}
      </p>
      <ul className='mt-3 flex flex-col gap-2'>
        {rules.map(rule => {
          const Icon = rule.ok ? CircleCheck : CircleX;
          return (
            <li key={rule.id} className='flex items-start gap-2'>
              <Icon
                className={`mt-0.5 h-4 w-4 shrink-0 ${rule.ok ? 'text-success-strong' : 'text-destructive-strong'}`}
                aria-hidden
              />
              <span className='text-sm text-foreground'>
                <span className='sr-only'>{rule.ok ? 'Cumple' : 'No cumple'}: </span>
                {rule.ok ? rule.label : rule.problem}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
