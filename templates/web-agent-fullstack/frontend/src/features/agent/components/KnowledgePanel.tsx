import { useCallback, useEffect, useState } from 'react';
import { Settings } from 'lucide-react';
import { HelpTip } from '@/components/HelpTip';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';
import { useCan } from '@/lib/access/permissions';
import { HELP, STEP_HELP } from '../knowledgeHelp';
import {
  fetchOverview,
  getDocument,
  listCollections,
  listDocuments,
  type Collection,
  type DocumentDetail,
  type KnowledgeDocument,
  type KnowledgeOverview,
} from '../knowledgeService';
import {
  STEP_LABEL,
  STEP_ORDER,
  deriveStep,
  reachableSteps,
  type KnowledgeStep,
} from '../knowledgeSteps';
import { CARD_CLASS } from './GuardrailParts';
import { KnowledgeAdd } from './KnowledgeAdd';
import { KnowledgeCollections } from './KnowledgeCollections';
import { KnowledgeDocuments } from './KnowledgeDocuments';
import { StateBadge, errorText } from './KnowledgeParts';
import { KnowledgePublish } from './KnowledgePublish';
import { KnowledgeReview } from './KnowledgeReview';
import { KnowledgeSearch } from './KnowledgeSearch';
import { KnowledgeSettings } from './KnowledgeSettings';
import { KnowledgeStepper } from './KnowledgeStepper';
import { KnowledgeStore } from './KnowledgeStore';

const POLL_MS = 2500;

/** One guided view: the steps on top, the documents beside, and the rest under "Configuración". */
export function KnowledgePanel() {
  const canView = useCan('knowledge.view');
  const canManage = useCan('knowledge.manage');
  const [overview, setOverview] = useState<KnowledgeOverview | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DocumentDetail | null>(null);
  // A step the person opened by hand; cleared after every change so the view moves on by itself.
  const [manualStep, setManualStep] = useState<KnowledgeStep | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [nextOverview, nextCollections, nextDocuments] = await Promise.all([
        fetchOverview(),
        listCollections(),
        listDocuments(),
      ]);
      setOverview(nextOverview);
      setCollections(nextCollections);
      setDocuments(nextDocuments);
      setError('');
    } catch (err) {
      setError(errorText(err, 'No se pudo cargar el conocimiento'));
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    try {
      setDetail(await getDocument(id));
    } catch {
      setDetail(null);
    }
  }, []);

  useEffect(() => {
    if (canView || canManage) void load();
  }, [load, canView, canManage]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
    else setDetail(null);
  }, [selectedId, loadDetail]);

  const refresh = useCallback(() => {
    setManualStep(null);
    void load();
    if (selectedId) void loadDetail(selectedId);
  }, [load, loadDetail, selectedId]);

  const current = detail && detail.document.id === selectedId ? detail : null;
  const selectedDoc = current?.document ?? documents.find(doc => doc.id === selectedId);
  const info = deriveStep(selectedDoc, current?.sections);

  const working =
    documents.some(doc => doc.status === 'uploaded' || doc.status === 'extracting') ||
    Boolean(current?.sections.some(section => section.state === 'processing'));
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      void load();
      if (selectedId) void loadDetail(selectedId);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [working, load, loadDetail, selectedId]);

  if (!canView && !canManage) {
    return (
      <p className='py-4 text-sm text-muted-foreground'>
        No tienes permisos para ver el conocimiento del agente. Contacta a tu administrador.
      </p>
    );
  }

  if (error) {
    return (
      <div className='flex flex-col items-start gap-3 py-4'>
        <p className='text-sm text-destructive'>{error}</p>
        <Button variant='outline' onClick={() => void load()}>
          Reintentar
        </Button>
      </div>
    );
  }

  if (!overview) {
    return (
      <div className='flex flex-col gap-3' role='status' aria-label='Cargando conocimiento'>
        <Skeleton className='h-6 w-64' />
        <Skeleton className='h-48 rounded-xl' />
      </div>
    );
  }

  const fragments = overview.counts.fragments;
  const empty = overview.counts.documents === 0;
  const reachable = reachableSteps(selectedDoc, fragments.published > 0);
  const step = manualStep && reachable[manualStep] ? manualStep : info.step;

  const openDocument = (id: string) => {
    setSelectedId(id);
    setManualStep(null);
  };

  const reviewDocument = (id: string) => {
    setSelectedId(id);
    setManualStep('review');
  };

  const content = () => {
    if (step === 'upload') {
      return (
        <>
          {selectedDoc && info.reading && (
            <section className={CARD_CLASS} role='status'>
              <p className='text-sm text-foreground'>Leyendo «{selectedDoc.title}»...</p>
              <p className='text-xs text-muted-foreground'>
                Se está sacando el texto del documento. Cuando termine, pulsa «Continuar a Revisar».
              </p>
            </section>
          )}
          {selectedDoc?.status === 'error' && (
            <section className={CARD_CLASS}>
              <p className='text-sm text-destructive'>{selectedDoc.error}</p>
              <p className='text-xs text-muted-foreground'>
                Usa «Volver a leer» en la lista, o sube el archivo de nuevo.
              </p>
            </section>
          )}
          {canManage ? (
            <KnowledgeAdd
              onAdded={() => {
                void load();
                // Stay here: the person may want to add more before reviewing anything.
                setManualStep('upload');
              }}
              onCollectionCreated={() => void load()}
            />
          ) : (
            <section className={CARD_CLASS}>
              <p className='text-sm text-muted-foreground'>
                Tu perfil puede ver el conocimiento, pero no agregar documentos.
              </p>
            </section>
          )}
          {documents.length > 0 && (
            <section className={CARD_CLASS}>
              <p className='text-sm text-foreground'>
                ¿Ya subiste todo? Continúa para revisar lo que agregaste. También puedes seguir
                agregando más contenido.
              </p>
              <div>
                <Button
                  disabled={!documents.some(doc => doc.status === 'ready')}
                  onClick={() => {
                    const target =
                      documents.find(
                        doc => doc.status === 'ready' && deriveStep(doc).step === 'review'
                      ) ?? documents.find(doc => doc.status === 'ready');
                    if (target) openDocument(target.id);
                  }}
                >
                  Continuar a Revisar
                </Button>
              </div>
            </section>
          )}
        </>
      );
    }
    if (step === 'test') return <KnowledgeSearch documents={documents} />;
    if (!current) {
      return (
        <section className={CARD_CLASS}>
          <p className='text-sm text-muted-foreground'>
            Elige un documento de la lista para {step === 'review' ? 'revisarlo' : 'publicarlo'}.
          </p>
        </section>
      );
    }
    if (step === 'review') {
      return (
        <KnowledgeReview
          key={current.document.id}
          canManage={canManage}
          detail={current}
          onChanged={refresh}
        />
      );
    }
    return (
      <KnowledgePublish
        canManage={canManage}
        detail={current}
        documents={documents}
        onSelect={id => {
          setSelectedId(id);
          setManualStep('publish');
        }}
        onChanged={refresh}
      />
    );
  };

  return (
    <div className='flex flex-col gap-4'>
      <div className='flex flex-wrap items-center gap-2 text-sm'>
        <span className='text-muted-foreground'>
          {overview.counts.collections} colección(es) · {overview.counts.documents} documento(s)
        </span>
        {(['verified', 'review', 'blocked', 'approved', 'published'] as const).map(
          state =>
            fragments[state] > 0 && (
              <StateBadge key={state} state={state} count={fragments[state]} />
            )
        )}
      </div>

      {empty && (
        <section className={CARD_CLASS}>
          <h2 className='text-base font-semibold text-foreground'>
            Enseña al agente lo que sabe tu negocio
          </h2>
          <p className='text-sm text-muted-foreground'>
            Sigue los cuatro pasos. Solo lo que apruebes y publiques lo usa el agente, siempre con
            el texto fiel al original.
          </p>
          <ol className='grid gap-1 text-sm'>
            {STEP_ORDER.map((item, index) => (
              <li key={item}>
                <strong className='font-medium text-foreground'>
                  {index + 1}. {STEP_LABEL[item]}:
                </strong>{' '}
                <span className='text-muted-foreground'>{STEP_HELP[item]}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <KnowledgeStepper current={step} reachable={reachable} onSelect={setManualStep} />

      <div
        className={cn(
          'grid items-start gap-4',
          documents.length > 0 && 'lg:grid-cols-[22rem_minmax(0,1fr)]'
        )}
      >
        {documents.length > 0 && (
          <KnowledgeDocuments
            documents={documents}
            collections={collections}
            selectedId={selectedId}
            selectedSections={current?.sections}
            canManage={canManage}
            onOpen={openDocument}
            onReview={reviewDocument}
            onChanged={refresh}
          />
        )}
        <div className='grid min-w-0 gap-4'>{content()}</div>
      </div>

      {(collections.length > 0 || overview.provider === 'pgvector') && (
        <Collapsible>
          <div className='flex items-center gap-1'>
            <CollapsibleTrigger asChild>
              <Button variant='outline' size='sm'>
                <Settings className='h-4 w-4' /> Configuración
              </Button>
            </CollapsibleTrigger>
            <HelpTip content={HELP.configuration} label='Ayuda: configuración' />
          </div>
          <CollapsibleContent className='mt-3 grid gap-4'>
            <KnowledgeCollections canManage={canManage} onChanged={() => void load()} />
            <KnowledgeSettings
              settings={overview.settings}
              canManage={canManage}
              onSaved={refresh}
            />
            <KnowledgeStore canManage={canManage} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}
