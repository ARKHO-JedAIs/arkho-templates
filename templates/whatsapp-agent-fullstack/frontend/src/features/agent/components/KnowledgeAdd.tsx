import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Plus, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { HELP } from '../knowledgeHelp';
import { ACCEPTED_FILES, formatSize } from '../knowledgeLabels';
import {
  createCollection,
  createDocument,
  listCollections,
  uploadDocument,
  type Collection,
  type DocumentMode,
} from '../knowledgeService';
import { CARD_CLASS } from './GuardrailParts';
import { FieldLabel, failToast } from './KnowledgeParts';

interface Pair {
  q: string;
  a: string;
}

interface UploadRow {
  name: string;
  progress: number;
  state: 'uploading' | 'done' | 'error';
  error?: string;
}

const MODE_HELP: Record<DocumentMode, string> = {
  literal:
    'Literal: el agente cita el texto tal como está en el original. Es la opción más segura.',
  reformat:
    'Reformateado: un modelo reescribe el texto para ordenarlo. Puede cambiar palabras: revisa cada fragmento contra el original antes de aprobar.',
};

export const faqToText = (pairs: Pair[]) =>
  pairs
    .filter(pair => pair.q.trim() && pair.a.trim())
    .map(pair => `Q: ${pair.q.trim()}\nA: ${pair.a.trim()}`)
    .join('\n\n');

const METHODS = [
  { id: 'files', label: 'Subir archivos' },
  { id: 'text', label: 'Pegar texto' },
  { id: 'faq', label: 'Preguntas frecuentes' },
] as const;

interface Props {
  onAdded: (documentId?: string) => void;
  /** A collection was created from this step, so the lists elsewhere can refresh. */
  onCollectionCreated?: () => void;
}

export function KnowledgeAdd({ onAdded, onCollectionCreated }: Props) {
  const [collections, setCollections] = useState<Collection[]>([]);
  const [collectionId, setCollectionId] = useState('');
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [tags, setTags] = useState('');
  const [mode, setMode] = useState<DocumentMode>('literal');
  const [method, setMethod] = useState<'files' | 'text' | 'faq' | null>(null);
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [dragging, setDragging] = useState(false);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [pairs, setPairs] = useState<Pair[]>([{ q: '', a: '' }]);
  const [faqTitle, setFaqTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void listCollections()
      .then(list => {
        setCollections(list);
        setCollectionId(current => current || list[0]?.id || '');
      })
      .catch(err => failToast(err, 'No se pudieron cargar las colecciones'));
  }, []);

  const tagList = () =>
    tags
      .split(',')
      .map(tag => tag.trim())
      .filter(Boolean);

  const patchRow = (name: string, patch: Partial<UploadRow>) =>
    setRows(current => current.map(row => (row.name === name ? { ...row, ...patch } : row)));

  const uploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    if (!collectionId) {
      toast.error('Primero crea o elige una colección y luego sube el archivo.');
      return;
    }
    setRows(files.map(file => ({ name: file.name, progress: 0, state: 'uploading' })));
    let last: string | undefined;
    for (const file of files) {
      try {
        const doc = await uploadDocument(
          { collectionId, title: file.name.replace(/\.[^.]+$/, ''), tags: tagList(), mode },
          file,
          fraction => patchRow(file.name, { progress: fraction })
        );
        last = doc.id;
        patchRow(file.name, { progress: 1, state: 'done' });
      } catch (err) {
        patchRow(file.name, {
          state: 'error',
          error: err instanceof Error ? err.message : 'No se pudo subir el archivo.',
        });
      }
    }
    if (last) {
      toast.success('Archivos subidos. Ya puedes revisarlos.');
      onAdded(files.length === 1 ? last : undefined);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    void uploadFiles(Array.from(event.dataTransfer.files));
  };

  const addInline = async (kind: 'text' | 'faq', docTitle: string, body: string) => {
    setBusy(true);
    try {
      const { document } = await createDocument({
        collectionId,
        title: docTitle.trim(),
        kind,
        tags: tagList(),
        mode,
        text: body,
      });
      toast.success('Contenido agregado.');
      if (kind === 'text') {
        setTitle('');
        setText('');
      } else {
        setFaqTitle('');
        setPairs([{ q: '', a: '' }]);
      }
      onAdded(document.id);
    } catch (err) {
      failToast(err, 'No se pudo agregar el contenido');
    } finally {
      setBusy(false);
    }
  };

  const updatePair = (index: number, patch: Partial<Pair>) =>
    setPairs(current => current.map((pair, i) => (i === index ? { ...pair, ...patch } : pair)));

  const createInline = async () => {
    const name = newName.trim();
    if (!name) return;
    setBusy(true);
    try {
      const created = await createCollection({ name });
      setCollections(current => [...current, created]);
      setCollectionId(created.id);
      setNewName('');
      setCreating(false);
      toast.success('Colección creada.');
      onCollectionCreated?.();
    } catch (err) {
      failToast(err, 'No se pudo crear la colección');
    } finally {
      setBusy(false);
    }
  };

  const showCreate = creating || collections.length === 0;

  return (
    <div className='grid gap-4'>
      <section className={CARD_CLASS}>
        {collections.length > 0 && (
          <div className='grid max-w-sm gap-1.5'>
            <FieldLabel htmlFor='add-collection' help={HELP.collection}>
              Colección
            </FieldLabel>
            <Select
              id='add-collection'
              value={collectionId}
              onChange={event => setCollectionId(event.target.value)}
            >
              {collections.map(collection => (
                <option key={collection.id} value={collection.id}>
                  {collection.name}
                </option>
              ))}
            </Select>
            {!showCreate && (
              <div>
                <Button type='button' variant='ghost' size='sm' onClick={() => setCreating(true)}>
                  <Plus className='h-4 w-4' /> Crear colección
                </Button>
              </div>
            )}
          </div>
        )}
        {showCreate && (
          <form
            className='flex flex-wrap items-end gap-2 rounded-lg border border-border p-3'
            onSubmit={event => {
              event.preventDefault();
              void createInline();
            }}
          >
            <div className='grid min-w-56 flex-1 gap-1.5'>
              <Label htmlFor='add-new-collection'>Nombre de la nueva colección</Label>
              <Input
                id='add-new-collection'
                value={newName}
                placeholder='Por ejemplo: Políticas'
                onChange={event => setNewName(event.target.value)}
              />
            </div>
            <Button type='submit' disabled={busy || !newName.trim()}>
              Crear colección
            </Button>
            {collections.length > 0 && (
              <Button type='button' variant='ghost' onClick={() => setCreating(false)}>
                Cancelar
              </Button>
            )}
          </form>
        )}
      </section>

      {collectionId && (
        <>
          <section className={CARD_CLASS}>
            <div className='grid gap-3 sm:grid-cols-2'>
              <div className='grid gap-1.5'>
                <FieldLabel htmlFor='add-tags' help={HELP.tags}>
                  Etiquetas (separadas por coma)
                </FieldLabel>
                <Input id='add-tags' value={tags} onChange={event => setTags(event.target.value)} />
              </div>
              <div className='grid gap-1.5'>
                <FieldLabel htmlFor='add-mode' help={HELP.mode}>
                  Modo
                </FieldLabel>
                <Select
                  id='add-mode'
                  value={mode}
                  onChange={event => setMode(event.target.value as DocumentMode)}
                >
                  <option value='literal'>Literal (recomendado)</option>
                  <option value='reformat'>Reformateado</option>
                </Select>
              </div>
            </div>
            <p
              className={cn(
                'text-xs',
                mode === 'reformat' ? 'text-warning' : 'text-muted-foreground'
              )}
            >
              {MODE_HELP[mode]}
            </p>
          </section>

          <section className={CARD_CLASS}>
            <h2 className='text-base font-semibold text-foreground'>
              ¿Cómo quieres agregar el contenido?
            </h2>
            <div className='flex flex-wrap gap-2'>
              {METHODS.map(item => (
                <Button
                  key={item.id}
                  type='button'
                  size='sm'
                  variant={method === item.id ? 'default' : 'outline'}
                  aria-pressed={method === item.id}
                  onClick={() => setMethod(method === item.id ? null : item.id)}
                >
                  {item.label}
                </Button>
              ))}
            </div>
            {method === null && (
              <p className='text-xs text-muted-foreground'>
                Elige una opción para ver su formulario.
              </p>
            )}
          </section>

          {method === 'files' && (
            <section className={CARD_CLASS}>
              <h2 className='text-base font-semibold text-foreground'>Subir archivos</h2>
              <div
                role='button'
                tabIndex={0}
                aria-label='Soltar archivos aquí o elegirlos'
                onClick={() => input.current?.click()}
                onKeyDown={event => event.key === 'Enter' && input.current?.click()}
                onDragOver={event => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
                className={cn(
                  'flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center text-sm text-muted-foreground',
                  dragging ? 'border-primary bg-primary/5' : 'border-border'
                )}
              >
                <Upload className='h-6 w-6' />
                <p>Arrastra aquí uno o varios archivos, o haz clic para elegirlos.</p>
                <p className='text-xs'>
                  TXT, MD, HTML, DOCX, PDF, CSV, XLSX e imágenes (PNG, JPG, WEBP).
                </p>
                <input
                  ref={input}
                  data-testid='knowledge-file-input'
                  type='file'
                  multiple
                  hidden
                  accept={ACCEPTED_FILES}
                  onChange={event => {
                    void uploadFiles(Array.from(event.target.files ?? []));
                    event.target.value = '';
                  }}
                />
              </div>
              {rows.length > 0 && (
                <ul className='grid gap-2'>
                  {rows.map(row => (
                    <li key={row.name} className='grid gap-1 text-sm'>
                      <div className='flex justify-between'>
                        <span className='truncate'>{row.name}</span>
                        <span className='text-xs text-muted-foreground'>
                          {row.state === 'done'
                            ? 'Subido'
                            : row.state === 'error'
                              ? 'Error'
                              : `${Math.round(row.progress * 100)}%`}
                        </span>
                      </div>
                      <div className='h-1.5 overflow-hidden rounded bg-muted'>
                        <div
                          className={cn(
                            'h-full',
                            row.state === 'error' ? 'bg-destructive' : 'bg-primary'
                          )}
                          style={{ width: `${Math.round(row.progress * 100)}%` }}
                        />
                      </div>
                      {row.error && <p className='text-xs text-destructive'>{row.error}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {method === 'text' && (
            <section className={CARD_CLASS}>
              <h2 className='text-base font-semibold text-foreground'>Pegar texto</h2>
              <div className='grid gap-1.5'>
                <Label htmlFor='text-title'>Título</Label>
                <Input
                  id='text-title'
                  value={title}
                  onChange={event => setTitle(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='text-body'>Texto</Label>
                <Textarea
                  id='text-body'
                  rows={6}
                  value={text}
                  onChange={event => setText(event.target.value)}
                />
              </div>
              <div>
                <Button
                  disabled={busy || !collectionId || !title.trim() || !text.trim()}
                  onClick={() => void addInline('text', title, text)}
                >
                  Agregar texto
                </Button>
              </div>
            </section>
          )}

          {method === 'faq' && (
            <section className={CARD_CLASS}>
              <h2 className='text-base font-semibold text-foreground'>Preguntas frecuentes</h2>
              <div className='grid gap-1.5'>
                <Label htmlFor='faq-title'>Título del conjunto</Label>
                <Input
                  id='faq-title'
                  value={faqTitle}
                  onChange={event => setFaqTitle(event.target.value)}
                />
              </div>
              {pairs.map((pair, index) => (
                <div key={index} className='grid gap-2 rounded-lg border border-border p-3'>
                  <div className='grid gap-1.5'>
                    <Label htmlFor={`faq-q-${index}`}>Pregunta {index + 1}</Label>
                    <Input
                      id={`faq-q-${index}`}
                      value={pair.q}
                      onChange={event => updatePair(index, { q: event.target.value })}
                    />
                  </div>
                  <div className='grid gap-1.5'>
                    <Label htmlFor={`faq-a-${index}`}>Respuesta {index + 1}</Label>
                    <Textarea
                      id={`faq-a-${index}`}
                      rows={2}
                      value={pair.a}
                      onChange={event => updatePair(index, { a: event.target.value })}
                    />
                  </div>
                  {pairs.length > 1 && (
                    <div>
                      <Button
                        variant='ghost'
                        size='sm'
                        onClick={() => setPairs(current => current.filter((_, i) => i !== index))}
                      >
                        <Trash2 className='h-4 w-4' /> Quitar
                      </Button>
                    </div>
                  )}
                </div>
              ))}
              <div className='flex flex-wrap gap-2'>
                <Button variant='outline' onClick={() => setPairs([...pairs, { q: '', a: '' }])}>
                  <Plus className='h-4 w-4' /> Otra pregunta
                </Button>
                <Button
                  disabled={busy || !collectionId || !faqTitle.trim() || !faqToText(pairs)}
                  onClick={() => void addInline('faq', faqTitle, faqToText(pairs))}
                >
                  Agregar preguntas
                </Button>
              </div>
              <p className='text-xs text-muted-foreground'>
                {formatSize(faqToText(pairs).length)} listos para agregar. Cada pareja queda como un
                fragmento.
              </p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
