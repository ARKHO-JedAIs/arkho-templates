import { useState } from 'react';
import { toast } from 'sonner';
import { HelpTip } from '@/components/HelpTip';
import { Button } from '@/components/ui/button';
import { formatDate } from '../format';
import { HELP } from '../knowledgeHelp';
import {
  publishDocument,
  restoreVersion,
  unpublishDocument,
  type DocumentDetail,
  type KnowledgeDocument,
} from '../knowledgeService';
import { openFragments } from '../knowledgeSteps';
import { CARD_CLASS } from './GuardrailParts';
import { Confirm, failToast } from './KnowledgeParts';

interface Props {
  canManage: boolean;
  detail: DocumentDetail;
  /** Every document, to see at a glance which ones the agent already uses. */
  documents?: KnowledgeDocument[];
  onSelect?: (id: string) => void;
  onChanged: () => void;
}

/** Step 3: what is ready, publish, take it back and the document's versions. */
export function KnowledgePublish({
  canManage,
  detail,
  documents = [],
  onSelect,
  onChanged,
}: Props) {
  const doc = detail.document;
  const counts = doc.counts;
  const waiting = openFragments(counts);
  const unprocessed = detail.sections.filter(section => section.state !== 'done').length;
  const [publishing, setPublishing] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<unknown>, done: string, fallback: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(done);
      onChanged();
      return true;
    } catch (err) {
      failToast(err, fallback);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className='grid gap-4'>
      {documents.length > 1 && onSelect && (
        <section className={CARD_CLASS} aria-label='Estado de todos los documentos'>
          <div>
            <h2 className='text-base font-semibold text-foreground'>Todos los documentos</h2>
            <p className='text-xs text-muted-foreground'>
              Se publica un documento a la vez. Elige cuál quieres publicar o despublicar.
            </p>
          </div>
          <ul className='grid gap-1 text-sm'>
            {documents.map(item => (
              <li key={item.id} className='flex flex-wrap items-center justify-between gap-2'>
                <span className={item.id === doc.id ? 'font-medium' : undefined}>
                  {item.title} · publicados {item.counts.published} · aprobados{' '}
                  {item.counts.approved}
                </span>
                {item.id === doc.id ? (
                  <span className='text-xs text-muted-foreground'>Seleccionado</span>
                ) : (
                  <Button
                    size='sm'
                    variant='outline'
                    aria-label={`Elegir ${item.title}`}
                    onClick={() => onSelect(item.id)}
                  >
                    Elegir
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={CARD_CLASS}>
        <div>
          <h2 className='text-base font-semibold text-foreground'>Publicar «{doc.title}»</h2>
          <p className='text-xs text-muted-foreground'>
            Solo lo aprobado llega al agente. Puedes publicar de a poco y volver a este paso.
          </p>
        </div>
        <dl className='grid gap-2 text-sm sm:grid-cols-2'>
          <div className='flex gap-2'>
            <dt className='text-muted-foreground'>Aprobados, listos para publicar:</dt>
            <dd className='font-medium'>{counts.approved}</dd>
          </div>
          <div className='flex gap-2'>
            <dt className='text-muted-foreground'>Ya publicados:</dt>
            <dd className='font-medium'>{counts.published}</dd>
          </div>
          <div className='flex gap-2'>
            <dt className='text-muted-foreground'>Por revisar o bloqueados:</dt>
            <dd className='font-medium'>{waiting}</dd>
          </div>
          <div className='flex gap-2'>
            <dt className='text-muted-foreground'>Secciones sin fragmentos:</dt>
            <dd className='font-medium'>{unprocessed}</dd>
          </div>
        </dl>
        {(waiting > 0 || unprocessed > 0) && (
          <p className='text-xs text-warning'>
            Lo que siga por revisar, bloqueado o sin fragmentos no se publica. Vuelve al paso
            «Revisar» si quieres incluirlo.
          </p>
        )}
        {canManage && (
          <div className='flex flex-wrap items-center gap-x-4 gap-y-2'>
            <div className='flex items-center gap-1'>
              <Button disabled={busy || counts.approved === 0} onClick={() => setPublishing(true)}>
                Publicar
              </Button>
              <HelpTip content={HELP.publish} label='Ayuda: publicar' />
            </div>
            <div className='flex items-center gap-1'>
              <Button
                variant='ghost'
                disabled={busy || counts.published === 0}
                onClick={() =>
                  void run(
                    () => unpublishDocument(doc.id),
                    'Documento despublicado: el agente deja de usarlo.',
                    'No se pudo despublicar'
                  )
                }
              >
                Despublicar
              </Button>
              <HelpTip content={HELP.unpublish} label='Ayuda: despublicar' />
            </div>
          </div>
        )}
      </section>

      {detail.versions.length > 0 && (
        <section className={CARD_CLASS}>
          <div className='flex items-center gap-1'>
            <h2 className='text-base font-semibold text-foreground'>Versiones del documento</h2>
            <HelpTip content={HELP.versions} label='Ayuda: versiones' />
          </div>
          <ul className='grid gap-1 text-sm'>
            {detail.versions.map(version => (
              <li
                key={version.version}
                className='flex flex-wrap items-center justify-between gap-2'
              >
                <span>
                  Versión {version.version} · {version.fileName} · {formatDate(version.createdAt)} ·{' '}
                  {version.createdBy}
                  {version.retiredAt
                    ? ' · retirada'
                    : version.version === doc.currentVersion
                      ? ' · vigente'
                      : ''}
                </span>
                {canManage && version.retiredAt && (
                  <Button
                    size='sm'
                    variant='outline'
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => restoreVersion(doc.id, version.version),
                        'Versión restaurada.',
                        'No se pudo restaurar la versión'
                      )
                    }
                  >
                    Restaurar
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <Confirm
        open={publishing}
        title='¿Publicar los fragmentos aprobados?'
        action='Publicar'
        busy={busy}
        onClose={() => setPublishing(false)}
        onConfirm={() =>
          void run(
            async () => {
              const result = await publishDocument(doc.id);
              toast.info(`${result.published} fragmentos publicados.`);
            },
            'El agente ya puede usar este conocimiento.',
            'No se pudo publicar'
          ).then(() => setPublishing(false))
        }
      >
        <p>
          {counts.approved} fragmentos aprobados quedarán disponibles para el agente en menos de un
          minuto. Los que sigan en revisión o bloqueados no se publican.
        </p>
      </Confirm>
    </div>
  );
}
