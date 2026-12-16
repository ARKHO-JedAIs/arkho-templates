import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  LIMITS,
  type GuardrailConfig,
  type GuardrailPattern,
  type GuardrailTestResult,
  type PiiAction,
  type PiiType,
} from '../guardrailsService';
import { FILTERS, PII, PII_ACTIONS } from '../guardrailLabels';
import { GuardrailCard, ToggleRow, WordsEditor } from './GuardrailParts';

const RUT_PATTERN: GuardrailPattern = {
  name: 'RUT',
  pattern: String.raw`\d{1,2}\.?\d{3}\.?\d{3}-[\dkK]`,
  action: 'BLOCK',
};

const FOUND_LABELS: Record<string, string> = {
  hate: 'Odio',
  insults: 'Insultos',
  sexual: 'Contenido sexual',
  violence: 'Violencia',
  misconduct: 'Conducta indebida',
  prompt_attack: 'Ataque al prompt',
};

/** `filter:insults` -> `Filtro: Insultos`, for the test result. */
function describeFound(label: string): string {
  const [kind, ...rest] = label.split(':');
  const detail = rest.join(':');
  if (kind === 'filter') return `Filtro: ${FOUND_LABELS[detail] ?? detail}`;
  if (kind === 'topic') return `Tema: ${detail}`;
  if (kind === 'word') return `Palabra: ${detail}`;
  if (kind === 'pii') return `Dato sensible: ${detail}`;
  if (kind === 'pattern') return `Dato personalizado: ${detail}`;
  return label;
}

interface TopicFormProps {
  disabled: boolean;
  onAdd: (topic: { name: string; definition: string; examples: string[] }) => void;
}

function TopicForm({ disabled, onAdd }: TopicFormProps) {
  const [name, setName] = useState('');
  const [definition, setDefinition] = useState('');
  const [examples, setExamples] = useState('');
  const lines = examples
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  const valid =
    name.trim() !== '' && definition.trim() !== '' && lines.length <= LIMITS.maxExamples;

  const add = () => {
    onAdd({ name: name.trim(), definition: definition.trim(), examples: lines });
    setName('');
    setDefinition('');
    setExamples('');
  };

  return (
    <div className='grid gap-2 rounded-lg border border-dashed border-border p-3'>
      <Input
        aria-label='Nombre del tema'
        placeholder='Nombre del tema, por ejemplo: Política electoral'
        value={name}
        maxLength={100}
        disabled={disabled}
        onChange={event => setName(event.target.value)}
      />
      <Input
        aria-label='Definición del tema'
        placeholder='Qué incluye este tema, en una frase'
        value={definition}
        maxLength={LIMITS.maxDefinition}
        disabled={disabled}
        onChange={event => setDefinition(event.target.value)}
      />
      <Textarea
        aria-label='Ejemplos del tema'
        placeholder={`Ejemplos de mensajes, uno por línea (hasta ${LIMITS.maxExamples}, opcional)`}
        value={examples}
        rows={3}
        disabled={disabled}
        onChange={event => setExamples(event.target.value)}
      />
      <div>
        <Button type='button' variant='outline' disabled={disabled || !valid} onClick={add}>
          <Plus className='mr-2 h-4 w-4' />
          Agregar tema
        </Button>
      </div>
    </div>
  );
}

interface PatternFormProps {
  disabled: boolean;
  hasRut: boolean;
  onAdd: (pattern: GuardrailPattern) => void;
}

function PatternForm({ disabled, hasRut, onAdd }: PatternFormProps) {
  const [name, setName] = useState('');
  const [pattern, setPattern] = useState('');
  const [action, setAction] = useState<GuardrailPattern['action']>('BLOCK');
  const valid = name.trim() !== '' && pattern !== '' && pattern.length <= LIMITS.maxPattern;

  return (
    <div className='grid gap-2 rounded-lg border border-dashed border-border p-3'>
      <p className='text-xs text-muted-foreground'>
        Para un dato que no está en la lista, como el RUT, agrégalo con su expresión regular.
      </p>
      <div className='flex flex-wrap gap-2'>
        <Input
          aria-label='Nombre del dato personalizado'
          placeholder='Nombre, por ejemplo: RUT'
          className='min-w-0 flex-1'
          value={name}
          maxLength={100}
          disabled={disabled}
          onChange={event => setName(event.target.value)}
        />
        <Select
          aria-label='Qué hacer con el dato personalizado'
          className='w-48'
          value={action}
          disabled={disabled}
          onChange={event => setAction(event.target.value as GuardrailPattern['action'])}
        >
          <option value='BLOCK'>Bloquear el mensaje</option>
          <option value='ANONYMIZE'>Ocultar el dato</option>
        </Select>
      </div>
      <Input
        aria-label='Expresión regular del dato'
        placeholder='Expresión regular'
        className='font-mono text-xs'
        value={pattern}
        disabled={disabled}
        onChange={event => setPattern(event.target.value)}
      />
      <div className='flex flex-wrap gap-2'>
        <Button
          type='button'
          variant='outline'
          disabled={disabled || !valid}
          onClick={() => {
            onAdd({ name: name.trim(), pattern, action });
            setName('');
            setPattern('');
          }}
        >
          <Plus className='mr-2 h-4 w-4' />
          Agregar dato personalizado
        </Button>
        {!hasRut && (
          <Button
            type='button'
            variant='ghost'
            disabled={disabled}
            onClick={() => onAdd(RUT_PATTERN)}
          >
            Agregar RUT chileno
          </Button>
        )}
      </div>
    </div>
  );
}

type Outcome = 'blocked' | 'masked' | 'pass';

const OUTCOME: Record<Outcome, { title: string; box: string }> = {
  blocked: { title: 'Bloqueado', box: 'bg-destructive-light text-destructive-strong' },
  masked: {
    title: 'Pasaría, ocultando un dato personal',
    box: 'bg-warning-light text-warning-strong',
  },
  pass: { title: 'Pasaría sin problema', box: 'bg-success-light text-success-strong' },
};

const outcomeOf = (result: GuardrailTestResult): Outcome =>
  result.blocked ? 'blocked' : result.masked ? 'masked' : 'pass';

interface PiiEditorProps {
  pii: GuardrailConfig['pii'];
  disabled: boolean;
  onChange: (pii: GuardrailConfig['pii']) => void;
}

/** Only the data types that are on are listed; the rest are added from the catalog. */
function PiiEditor({ pii, disabled, onChange }: PiiEditorProps) {
  const [type, setType] = useState<PiiType | ''>('');
  const [action, setAction] = useState<PiiAction>('ANONYMIZE');
  const active = PII.filter(item => pii[item.id] !== 'OFF');
  const available = PII.filter(item => pii[item.id] === 'OFF');

  return (
    <div className='grid gap-3'>
      {active.length === 0 && (
        <p className='text-sm text-muted-foreground'>
          Ningún dato protegido todavía. Agrégalos desde la lista.
        </p>
      )}
      {active.map(item => (
        <div key={item.id} className='flex items-center justify-between gap-3'>
          <label htmlFor={`pii-${item.id}`} className='min-w-0 text-sm text-foreground'>
            {item.label}
          </label>
          <div className='flex shrink-0 items-center gap-1'>
            <Select
              id={`pii-${item.id}`}
              className='w-44'
              value={pii[item.id]}
              disabled={disabled}
              onChange={event => onChange({ ...pii, [item.id]: event.target.value as PiiAction })}
            >
              {PII_ACTIONS.filter(option => option.id !== 'OFF').map(option => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </Select>
            <Button
              type='button'
              variant='ghost'
              size='icon'
              aria-label={`Quitar ${item.label}`}
              disabled={disabled}
              onClick={() => onChange({ ...pii, [item.id]: 'OFF' })}
            >
              <Trash2 className='h-4 w-4' />
            </Button>
          </div>
        </div>
      ))}
      {available.length > 0 && (
        <div className='flex flex-wrap gap-2 rounded-lg border border-dashed border-border p-3'>
          <Select
            aria-label='Dato sensible a agregar'
            className='min-w-0 flex-1'
            value={type}
            disabled={disabled}
            onChange={event => setType(event.target.value as PiiType | '')}
          >
            <option value=''>Elige un dato…</option>
            {available.map(item => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </Select>
          <Select
            aria-label='Qué hacer con el dato a agregar'
            className='w-44'
            value={action}
            disabled={disabled}
            onChange={event => setAction(event.target.value as PiiAction)}
          >
            {PII_ACTIONS.filter(option => option.id !== 'OFF').map(option => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </Select>
          <Button
            type='button'
            variant='outline'
            disabled={disabled || type === ''}
            onClick={() => {
              if (type === '') return;
              onChange({ ...pii, [type]: action });
              setType('');
            }}
          >
            <Plus className='mr-2 h-4 w-4' />
            Agregar dato
          </Button>
        </div>
      )}
    </div>
  );
}

interface TestCardProps {
  ready: boolean;
  onTest: (text: string, source: 'INPUT' | 'OUTPUT') => Promise<GuardrailTestResult>;
}

function TestCard({ ready, onTest }: TestCardProps) {
  const [text, setText] = useState('');
  const [source, setSource] = useState<'INPUT' | 'OUTPUT'>('INPUT');
  const [result, setResult] = useState<GuardrailTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      setResult(await onTest(text, source));
    } catch (err) {
      setResult(null);
      setError(err instanceof Error ? err.message : 'No se pudo probar.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <GuardrailCard
      title='Probar'
      description='Prueba el borrador con un mensaje, sin enviarlo al agente.'
    >
      <Textarea
        aria-label='Mensaje de prueba'
        placeholder='Escribe un mensaje de prueba'
        rows={3}
        value={text}
        maxLength={LIMITS.maxTest}
        disabled={!ready}
        onChange={event => setText(event.target.value)}
      />
      <div className='flex flex-wrap items-center gap-2'>
        <Select
          aria-label='Qué probar'
          className='w-56'
          value={source}
          disabled={!ready}
          onChange={event => setSource(event.target.value as 'INPUT' | 'OUTPUT')}
        >
          <option value='INPUT'>Mensaje del usuario</option>
          <option value='OUTPUT'>Respuesta del agente</option>
        </Select>
        <Button
          variant='outline'
          disabled={!ready || running || text.trim() === ''}
          onClick={() => void run()}
        >
          {running ? 'Probando…' : 'Probar'}
        </Button>
      </div>
      {!ready && (
        <p className='text-xs text-muted-foreground'>Guarda el borrador para poder probarlo.</p>
      )}
      {error && <p className='text-sm text-destructive'>{error}</p>}
      {result && (
        <div
          role='status'
          className={`grid gap-1 rounded-lg p-3 text-sm ${OUTCOME[outcomeOf(result)].box}`}
        >
          <p className='font-semibold'>{OUTCOME[outcomeOf(result)].title}</p>
          {result.found.length > 0 && (
            <p className='text-xs'>{result.found.map(describeFound).join(' · ')}</p>
          )}
          {result.blocked && result.message && (
            <p className='text-xs'>La persona vería: «{result.message}»</p>
          )}
          {result.masked && result.message && (
            <p className='text-xs'>Se enviaría así: «{result.message}»</p>
          )}
        </div>
      )}
    </GuardrailCard>
  );
}

interface AwsGuardrailCardsProps {
  config: GuardrailConfig;
  canEdit: boolean;
  /** The draft is saved and unchanged, so a test reflects what is on screen. */
  canTest: boolean;
  onChange: (config: GuardrailConfig) => void;
  onTest: (text: string, source: 'INPUT' | 'OUTPUT') => Promise<GuardrailTestResult>;
}

/** The managed guardrail's draft: every card edits one part of it. */
export function AwsGuardrailCards({
  config,
  canEdit,
  canTest,
  onChange,
  onTest,
}: AwsGuardrailCardsProps) {
  const disabled = !canEdit;
  const hasRut = config.patterns.some(item => item.name.toLowerCase() === 'rut');

  return (
    <div className='grid items-start gap-5 lg:grid-cols-2'>
      <div className='grid gap-5'>
        <GuardrailCard
          title='Filtros de contenido'
          description='Enciende lo que no quieres que el agente reciba ni responda.'
        >
          <div className='grid gap-4'>
            {FILTERS.map(filter => (
              <ToggleRow
                key={filter.id}
                id={`filter-${filter.id}`}
                label={filter.label}
                hint={filter.hint}
                checked={config.filters[filter.id]}
                disabled={disabled}
                onChange={checked =>
                  onChange({ ...config, filters: { ...config.filters, [filter.id]: checked } })
                }
              />
            ))}
          </div>
        </GuardrailCard>

        <GuardrailCard
          title='Datos sensibles'
          description='Elige qué datos personales proteger y qué hacer cuando aparecen en un mensaje o en una respuesta.'
        >
          <PiiEditor
            pii={config.pii}
            disabled={disabled}
            onChange={pii => onChange({ ...config, pii })}
          />

          {config.patterns.length > 0 && (
            <ul className='grid gap-2'>
              {config.patterns.map(item => (
                <li
                  key={item.name}
                  className='flex items-center justify-between gap-3 rounded-lg bg-muted px-3 py-2'
                >
                  <div className='min-w-0'>
                    <p className='text-sm font-medium text-foreground'>
                      {item.name}{' '}
                      <span className='text-xs font-normal text-muted-foreground'>
                        · {item.action === 'BLOCK' ? 'Bloquear el mensaje' : 'Ocultar el dato'}
                      </span>
                    </p>
                    <p className='truncate font-mono text-xs text-muted-foreground'>
                      {item.pattern}
                    </p>
                  </div>
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon'
                    aria-label={`Quitar ${item.name}`}
                    disabled={disabled}
                    onClick={() =>
                      onChange({
                        ...config,
                        patterns: config.patterns.filter(other => other !== item),
                      })
                    }
                  >
                    <Trash2 className='h-4 w-4' />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {config.patterns.length < LIMITS.maxPatterns && (
            <PatternForm
              disabled={disabled}
              hasRut={hasRut}
              onAdd={pattern => {
                if (
                  config.patterns.some(
                    other => other.name.toLowerCase() === pattern.name.toLowerCase()
                  )
                )
                  return;
                onChange({ ...config, patterns: [...config.patterns, pattern] });
              }}
            />
          )}
        </GuardrailCard>
      </div>

      <div className='grid gap-5'>
        <GuardrailCard
          title='Temas prohibidos'
          description='Temas de los que el agente no debe hablar. Cada uno lleva un nombre, una definición y, si quieres, ejemplos.'
        >
          {config.topics.length > 0 && (
            <ul className='grid gap-2'>
              {config.topics.map(topic => (
                <li
                  key={topic.name}
                  className='flex items-start justify-between gap-3 rounded-lg bg-muted px-3 py-2'
                >
                  <div className='min-w-0'>
                    <p className='text-sm font-medium text-foreground'>{topic.name}</p>
                    <p className='text-xs text-muted-foreground'>{topic.definition}</p>
                    {topic.examples.length > 0 && (
                      <p className='text-xs text-muted-foreground'>
                        Ejemplos: {topic.examples.join(' · ')}
                      </p>
                    )}
                  </div>
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon'
                    aria-label={`Quitar ${topic.name}`}
                    disabled={disabled}
                    onClick={() =>
                      onChange({
                        ...config,
                        topics: config.topics.filter(other => other !== topic),
                      })
                    }
                  >
                    <Trash2 className='h-4 w-4' />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {config.topics.length < LIMITS.maxTopics && (
            <TopicForm
              disabled={disabled}
              onAdd={topic => {
                if (
                  config.topics.some(other => other.name.toLowerCase() === topic.name.toLowerCase())
                )
                  return;
                onChange({ ...config, topics: [...config.topics, topic] });
              }}
            />
          )}
        </GuardrailCard>

        <GuardrailCard
          title='Palabras bloqueadas'
          description='Si aparece alguna de estas palabras o frases, se bloquea.'
        >
          <WordsEditor
            words={config.words}
            disabled={disabled}
            label='Agregar palabra o frase'
            onChange={words => onChange({ ...config, words })}
          />
        </GuardrailCard>

        <GuardrailCard
          title='Mensajes al bloquear'
          description='Lo que ve la persona cuando se bloquea su mensaje o la respuesta del agente.'
        >
          <div className='grid gap-3'>
            <div className='grid gap-1.5'>
              <label htmlFor='message-input' className='text-sm font-medium text-foreground'>
                Cuando se bloquea el mensaje del usuario
              </label>
              <Input
                id='message-input'
                value={config.messages.input}
                maxLength={LIMITS.maxMessage}
                disabled={disabled}
                onChange={event =>
                  onChange({
                    ...config,
                    messages: { ...config.messages, input: event.target.value },
                  })
                }
              />
            </div>
            <div className='grid gap-1.5'>
              <label htmlFor='message-output' className='text-sm font-medium text-foreground'>
                Cuando se bloquea la respuesta del agente
              </label>
              <Input
                id='message-output'
                value={config.messages.output}
                maxLength={LIMITS.maxMessage}
                disabled={disabled}
                onChange={event =>
                  onChange({
                    ...config,
                    messages: { ...config.messages, output: event.target.value },
                  })
                }
              />
            </div>
          </div>
        </GuardrailCard>

        <TestCard ready={canTest} onTest={onTest} />
      </div>
    </div>
  );
}
