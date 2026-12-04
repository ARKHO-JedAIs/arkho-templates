import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { HelpTip } from '@/components/HelpTip';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LIMITS, MAX_PARAMETERS, allParameterNames, isParameterName, variableUses } from '../types';

interface ParametersPanelProps {
  instructions: string;
  parameters: Record<string, string>;
  onChange: (parameters: Record<string, string>) => void;
}

/**
 * Every parameter of the agent: the ones the instructions use (they need a
 * value to publish) and the catalog of the ones not used yet, ready to insert
 * by typing `{` in the instructions. The agent replaces each variable with its
 * value on every answer.
 */
export function ParametersPanel({ instructions, parameters, onChange }: ParametersPanelProps) {
  const names = allParameterNames(instructions, parameters);
  const uses = variableUses(instructions);
  const [newName, setNewName] = useState('');
  const [newValue, setNewValue] = useState('');

  const trimmedName = newName.trim();
  const nameError =
    trimmedName === ''
      ? null
      : !isParameterName(trimmedName)
        ? 'Usa letras, números y guion bajo, empezando por una letra.'
        : names.includes(trimmedName)
          ? 'Ese parámetro ya existe.'
          : null;
  const full = Object.keys(parameters).length >= MAX_PARAMETERS;
  const canAdd = trimmedName !== '' && !nameError && newValue.trim() !== '' && !full;

  const add = () => {
    if (!canAdd) return;
    onChange({ ...parameters, [trimmedName]: newValue.trim() });
    setNewName('');
    setNewValue('');
  };

  const remove = (name: string) => {
    const next = { ...parameters };
    delete next[name];
    onChange(next);
  };

  const usedNames = names.filter(name => (uses[name] ?? 0) > 0);
  const unusedNames = names.filter(name => !uses[name]);

  const renderRow = (name: string) => {
    const count = uses[name] ?? 0;
    const missing = count > 0 && !parameters[name]?.trim();
    return (
      <div
        key={name}
        className='grid grid-cols-1 items-center gap-2 py-2 sm:grid-cols-[minmax(0,14rem)_1fr_5.5rem]'
      >
        <label htmlFor={`agent-param-${name}`} className='min-w-0 truncate'>
          <span className='instructions-variable'>{name}</span>
        </label>
        <div className='flex flex-col gap-1'>
          <Input
            id={`agent-param-${name}`}
            value={parameters[name] ?? ''}
            maxLength={LIMITS.parameter}
            onChange={e => onChange({ ...parameters, [name]: e.target.value })}
            placeholder='Valor'
            aria-invalid={missing || undefined}
            className={missing ? 'border-destructive' : undefined}
          />
          {missing && <p className='text-xs text-destructive'>Falta su valor.</p>}
        </div>
        <div className='flex items-center justify-end gap-1'>
          {count > 0 ? (
            <Badge variant='outline' className='font-normal'>
              {count} {count === 1 ? 'vez' : 'veces'}
            </Badge>
          ) : (
            <Button
              type='button'
              variant='ghost'
              size='icon'
              title={`Eliminar ${name}`}
              aria-label={`Eliminar ${name}`}
              onClick={() => remove(name)}
            >
              <Trash2 className='h-4 w-4' />
            </Button>
          )}
        </div>
      </div>
    );
  };

  const header = (
    <div className='hidden grid-cols-[minmax(0,14rem)_1fr_5.5rem] gap-2 text-xs font-semibold text-muted-foreground sm:grid'>
      <span>Nombre</span>
      <span>Valor</span>
      <span className='text-right'>Usos</span>
    </div>
  );

  // A group with no parameters is not shown at all.
  const renderGroup = (id: string, title: string, help: string, group: string[]) =>
    group.length === 0 ? null : (
      <section className='flex flex-col gap-3' aria-labelledby={id}>
        <div className='flex items-center gap-1.5 border-b border-border pb-2'>
          <h3 id={id} className='text-sm font-semibold'>
            {title}
          </h3>
          <HelpTip content={help} side='right' />
        </div>
        <div className='divide-y divide-border/60'>
          {header}
          {group.map(renderRow)}
        </div>
      </section>
    );

  return (
    <div className='grid min-w-0 content-start gap-5'>
      {renderGroup(
        'params-used',
        'En uso',
        'Aparecen en las instrucciones. El agente reemplaza cada uno por su valor al responder, así que todos necesitan un valor para poder publicar.',
        usedNames
      )}
      {renderGroup(
        'params-unused',
        'Sin usar',
        'Están guardados pero no aparecen en las instrucciones, así que el agente no los ve. Para usar uno, escribe { en las instrucciones y elígelo de la lista.',
        unusedNames
      )}

      <div className='flex flex-col gap-2 rounded-xl border border-border p-4'>
        <p className='text-sm font-medium'>Nuevo parámetro</p>
        <div className='grid gap-2 sm:grid-cols-[1fr_1fr_auto]'>
          <Input
            value={newName}
            onChange={e => setNewName(e.target.value)}
            placeholder='nombre (ej. horario_atencion)'
            aria-label='Nombre del parámetro'
            maxLength={100}
            className='font-mono'
          />
          <Input
            value={newValue}
            onChange={e => setNewValue(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') add();
            }}
            placeholder='Valor'
            aria-label='Valor del parámetro'
            maxLength={LIMITS.parameter}
          />
          <Button type='button' onClick={add} disabled={!canAdd}>
            <Plus className='mr-1.5 h-4 w-4' aria-hidden />
            Agregar
          </Button>
        </div>
        {nameError && <p className='text-xs text-destructive'>{nameError}</p>}
        {full && (
          <p className='text-xs text-muted-foreground'>
            Ya hay {MAX_PARAMETERS} parámetros, el máximo. Elimina uno sin usar para agregar otro.
          </p>
        )}
      </div>
    </div>
  );
}
