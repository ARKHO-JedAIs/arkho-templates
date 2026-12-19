import { useCallback, useEffect, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { HelpTip } from '@/components/HelpTip';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { HELP } from '../knowledgeHelp';
import {
  createCollection,
  deleteCollection,
  listCollections,
  updateCollection,
  type Collection,
} from '../knowledgeService';
import { CARD_CLASS } from './GuardrailParts';
import { Confirm, errorText, failToast } from './KnowledgeParts';

interface Props {
  canManage: boolean;
  onChanged: () => void;
}

/** Edit and delete collections; creating one also happens inline in the Subir step. */
export function KnowledgeCollections({ canManage, onChanged }: Props) {
  const [collections, setCollections] = useState<Collection[]>([]);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Collection | 'new' | null>(null);
  const [form, setForm] = useState({ name: '', description: '', instructions: '' });
  const [deleting, setDeleting] = useState<Collection | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setCollections(await listCollections());
      setError('');
    } catch (err) {
      setError(errorText(err, 'No se pudieron cargar las colecciones'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<unknown>, done: string, fallback: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(done);
      await load();
      onChanged();
      return true;
    } catch (err) {
      failToast(err, fallback);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openEditor = (target: Collection | 'new') => {
    setForm(
      target === 'new'
        ? { name: '', description: '', instructions: '' }
        : {
            name: target.name,
            description: target.description,
            instructions: target.instructions,
          }
    );
    setEditing(target);
  };

  const save = async () => {
    const target = editing;
    if (!target) return;
    const ok = await run(
      () => (target === 'new' ? createCollection(form) : updateCollection(target.id, form)),
      target === 'new' ? 'Colección creada.' : 'Colección guardada.',
      'No se pudo guardar la colección'
    );
    if (ok) setEditing(null);
  };

  if (error) {
    return (
      <div className='flex flex-col items-start gap-3'>
        <p className='text-sm text-destructive'>{error}</p>
        <Button variant='outline' onClick={() => void load()}>
          Reintentar
        </Button>
      </div>
    );
  }

  return (
    <section className={CARD_CLASS}>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div>
          <div className='flex items-center gap-1'>
            <h2 className='text-base font-semibold text-foreground'>Colecciones</h2>
            <HelpTip content={HELP.collection} label='Ayuda: colecciones' />
          </div>
          <p className='text-xs text-muted-foreground'>
            Agrupan los documentos por tema (por ejemplo, «Políticas» o «Tarifas»).
          </p>
        </div>
        {canManage && (
          <Button size='sm' onClick={() => openEditor('new')}>
            <Plus className='h-4 w-4' /> Nueva colección
          </Button>
        )}
      </div>
      {collections.length === 0 ? (
        <p className='text-sm text-muted-foreground'>
          Aún no hay colecciones. Crea una aquí o directamente al subir tu primer documento.
        </p>
      ) : (
        <ul className='grid gap-2'>
          {collections.map(collection => (
            <li
              key={collection.id}
              className='flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2'
            >
              <div className='min-w-0'>
                <p className='text-sm font-medium text-foreground'>{collection.name}</p>
                <p className='text-xs text-muted-foreground'>
                  {collection.documentCount} documento(s)
                  {collection.description ? ` · ${collection.description}` : ''}
                </p>
              </div>
              {canManage && (
                <div className='flex gap-1'>
                  <Button
                    variant='ghost'
                    size='icon'
                    aria-label={`Editar ${collection.name}`}
                    onClick={() => openEditor(collection)}
                  >
                    <Pencil className='h-4 w-4' />
                  </Button>
                  <Button
                    variant='ghost'
                    size='icon'
                    aria-label={`Eliminar ${collection.name}`}
                    onClick={() => setDeleting(collection)}
                  >
                    <Trash2 className='h-4 w-4' />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <Dialog open={editing !== null} onOpenChange={open => !open && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing === 'new' ? 'Nueva colección' : 'Editar colección'}</DialogTitle>
          </DialogHeader>
          <div className='grid gap-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='col-name'>Nombre</Label>
              <Input
                id='col-name'
                value={form.name}
                onChange={event => setForm({ ...form, name: event.target.value })}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='col-desc'>Descripción</Label>
              <Input
                id='col-desc'
                value={form.description}
                onChange={event => setForm({ ...form, description: event.target.value })}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='col-ins'>Instrucciones para el agente (opcional)</Label>
              <Textarea
                id='col-ins'
                rows={3}
                value={form.instructions}
                onChange={event => setForm({ ...form, instructions: event.target.value })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant='ghost' onClick={() => setEditing(null)} disabled={busy}>
              Cancelar
            </Button>
            <Button onClick={() => void save()} disabled={busy || !form.name.trim()}>
              Guardar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Confirm
        open={deleting !== null}
        title='¿Eliminar la colección?'
        action='Eliminar'
        busy={busy}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          const target = deleting;
          if (!target) return;
          void run(
            () => deleteCollection(target.id),
            'Colección eliminada.',
            'No se pudo eliminar la colección'
          ).then(() => setDeleting(null));
        }}
      >
        <p>
          Solo se puede eliminar una colección vacía. Si tiene documentos, elimínalos o muévelos
          primero.
        </p>
      </Confirm>
    </section>
  );
}
