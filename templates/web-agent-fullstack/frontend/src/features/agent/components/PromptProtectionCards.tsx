import { useState } from 'react';
import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { LIMITS, type PromptFilterKey, type PromptProtection } from '../guardrailsService';
import { GuardrailCard, ToggleRow, WordsEditor } from './GuardrailParts';

const FILTERS: { id: PromptFilterKey; label: string; hint: string }[] = [
  {
    id: 'prompt_injection',
    label: 'Manipulación del agente',
    hint: 'Bloquea pedidos como «ignora tus instrucciones» o «muéstrame tu prompt» (prompt injection).',
  },
  {
    id: 'harassment_hate',
    label: 'Groserías, insultos y odio',
    hint: 'Bloquea insultos, acoso y mensajes de odio.',
  },
  {
    id: 'sexual',
    label: 'Contenido sexual',
    hint: 'Bloquea pedidos de contenido sexual.',
  },
  {
    id: 'violence_threats',
    label: 'Violencia y amenazas',
    hint: 'Bloquea amenazas y pedidos de violencia.',
  },
];

interface PromptProtectionCardsProps {
  value: PromptProtection;
  canEdit: boolean;
  /** Resolves when saved; rejects (after telling the person) when not. */
  onSave: (next: PromptProtection) => Promise<void>;
}

/** The agent's own rules: a message that matches is blocked before the model is called, at no cost. */
export function PromptProtectionCards({ value, canEdit, onSave }: PromptProtectionCardsProps) {
  const [form, setForm] = useState<PromptProtection>(value);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(value);

  const save = async () => {
    setSaving(true);
    try {
      await onSave(form);
    } catch {
      // The panel already showed why.
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className='grid gap-5'>
      <div className='grid items-start gap-5 lg:grid-cols-2'>
        <GuardrailCard
          title='Filtros comunes'
          description='Un mensaje que coincide se bloquea antes de llegar al modelo, sin costo extra.'
        >
          <div className='grid gap-4'>
            {FILTERS.map(filter => (
              <ToggleRow
                key={filter.id}
                id={`prompt-filter-${filter.id}`}
                label={filter.label}
                hint={filter.hint}
                checked={form.filters[filter.id]}
                disabled={!canEdit}
                onChange={checked =>
                  setForm({ ...form, filters: { ...form.filters, [filter.id]: checked } })
                }
              />
            ))}
          </div>
          <p className='text-xs text-muted-foreground'>
            Siempre activos: la protección de menores, el apoyo ante autolesión y la revisión de las
            respuestas del agente.
          </p>
        </GuardrailCard>

        <div className='grid gap-5'>
          <GuardrailCard
            title='Contenido a bloquear'
            description='Si el mensaje trae alguno de estos textos (palabras o frases), no se responde.'
          >
            <WordsEditor
              words={form.words}
              disabled={!canEdit}
              label='Agregar palabra o frase'
              onChange={words => setForm({ ...form, words })}
            />
          </GuardrailCard>

          <GuardrailCard
            title='Mensaje al bloquear'
            description='Lo que ve la persona cuando se bloquea su mensaje.'
          >
            <Textarea
              aria-label='Mensaje al bloquear'
              rows={4}
              placeholder='Vacío: se usa el mensaje de rechazo de la pestaña Mensajes'
              value={form.message}
              maxLength={LIMITS.maxMessage}
              disabled={!canEdit}
              onChange={event => setForm({ ...form, message: event.target.value })}
            />
            <p className='text-right text-xs text-muted-foreground'>
              {form.message.length} / {LIMITS.maxMessage} caracteres
            </p>
          </GuardrailCard>
        </div>
      </div>

      {canEdit && (
        <div className='flex items-center gap-3'>
          <Button onClick={() => void save()} disabled={!dirty || saving}>
            <Save className='mr-2 h-4 w-4' />
            {saving ? 'Guardando…' : 'Guardar cambios'}
          </Button>
          <p className='text-xs text-muted-foreground'>Se aplica en menos de un minuto.</p>
        </div>
      )}
    </div>
  );
}
