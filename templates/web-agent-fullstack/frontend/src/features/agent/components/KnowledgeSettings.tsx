import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { HELP } from '../knowledgeHelp';
import { saveSettings, type KnowledgeSettings as Settings } from '../knowledgeService';
import { CARD_CLASS } from './GuardrailParts';
import { FieldLabel, failToast } from './KnowledgeParts';

interface Props {
  settings: Settings;
  canManage: boolean;
  onSaved: () => void;
}

export function KnowledgeSettings({ settings, canManage, onSaved }: Props) {
  const [form, setForm] = useState(settings);
  const [busy, setBusy] = useState(false);
  useEffect(() => setForm(settings), [settings]);

  const invalid =
    form.topK < 1 ||
    form.topK > 20 ||
    form.minScore < 0 ||
    form.minScore > 1 ||
    form.chunkTokens < 100 ||
    form.chunkTokens > 2000 ||
    !form.structuringModelId.trim();

  const save = async () => {
    setBusy(true);
    try {
      await saveSettings(form);
      toast.success('Ajustes guardados.');
      onSaved();
    } catch (err) {
      failToast(err, 'No se pudieron guardar los ajustes');
    } finally {
      setBusy(false);
    }
  };

  const number = (key: 'topK' | 'minScore' | 'chunkTokens') => ({
    value: String(form[key]),
    disabled: !canManage,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      setForm({ ...form, [key]: Number(event.target.value) }),
  });

  return (
    <section className={CARD_CLASS}>
      <h2 className='text-base font-semibold text-foreground'>Ajustes de búsqueda</h2>
      <div className='grid gap-4 sm:grid-cols-3'>
        <div className='grid gap-1.5'>
          <FieldLabel htmlFor='k-top' help={HELP.topK}>
            Fragmentos por respuesta
          </FieldLabel>
          <Input id='k-top' type='number' min={1} max={20} {...number('topK')} />
          <p className='text-xs text-muted-foreground'>
            Entre 1 y 20. Más fragmentos, más contexto y más costo.
          </p>
        </div>
        <div className='grid gap-1.5'>
          <FieldLabel htmlFor='k-min' help={HELP.minScore}>
            Puntaje mínimo
          </FieldLabel>
          <Input id='k-min' type='number' min={0} max={1} step={0.05} {...number('minScore')} />
          <p className='text-xs text-muted-foreground'>
            0,3 es un valor normal con Titan; sube si llegan resultados que no tienen que ver.
          </p>
        </div>
        <div className='grid gap-1.5'>
          <FieldLabel htmlFor='k-chunk' help={HELP.chunkTokens}>
            Tamaño del fragmento (tokens)
          </FieldLabel>
          <Input id='k-chunk' type='number' min={100} max={2000} {...number('chunkTokens')} />
        </div>
      </div>
      <div className='flex items-center justify-between gap-3'>
        <div>
          <FieldLabel htmlFor='k-cite' help={HELP.citeSources}>
            Citar la fuente
          </FieldLabel>
          <p className='text-xs text-muted-foreground'>
            El agente menciona de qué documento sale lo que responde.
          </p>
        </div>
        <Switch
          id='k-cite'
          checked={form.citeSources}
          disabled={!canManage}
          onCheckedChange={citeSources => setForm({ ...form, citeSources })}
        />
      </div>
      <div className='grid gap-4 sm:grid-cols-2'>
        <div className='grid gap-1.5'>
          <FieldLabel htmlFor='k-model' help={HELP.structuringModel}>
            Modelo que ordena los documentos
          </FieldLabel>
          <Input
            id='k-model'
            value={form.structuringModelId}
            disabled={!canManage}
            onChange={event => setForm({ ...form, structuringModelId: event.target.value })}
          />
        </div>
        <div className='grid gap-1.5'>
          <FieldLabel htmlFor='k-embed' help={HELP.embedding}>
            Modelo de búsqueda (embeddings)
          </FieldLabel>
          <Input id='k-embed' value={form.embeddingModelId} readOnly disabled />
          <p className='text-xs text-warning'>
            Cambiarlo obliga a volver a indexar todo el contenido, por eso solo se cambia al
            desplegar.
          </p>
        </div>
      </div>
      {canManage && (
        <div>
          <Button disabled={busy || invalid} onClick={() => void save()}>
            Guardar ajustes
          </Button>
        </div>
      )}
    </section>
  );
}
