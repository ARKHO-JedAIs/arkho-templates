import { useEffect, useState } from 'react';
import { Play, Search } from 'lucide-react';
import { HelpTip } from '@/components/HelpTip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { HELP } from '../knowledgeHelp';
import {
  listFragments,
  searchKnowledge,
  type Fragment,
  type KnowledgeDocument,
  type SearchResponse,
} from '../knowledgeService';
import { CARD_CLASS } from './GuardrailParts';
import { failToast } from './KnowledgeParts';

const SUGGESTION_COUNT = 5;

// One question per published fragment, taken round-robin across documents so the
// sample covers everything. They come from the fragment's own aids (written when
// the fragments were generated), so nothing here is invented at test time.
export function suggestQuestions(fragments: Fragment[][], count = SUGGESTION_COUNT): string[] {
  const queues = fragments.map(list =>
    list
      .map(
        f =>
          f.aids.questions.find(q => q.trim()) ??
          (f.aids.title ? `¿Qué dice sobre ${f.aids.title}?` : '')
      )
      .filter(Boolean)
  );
  const out: string[] = [];
  for (let round = 0; out.length < count; round++) {
    let added = false;
    for (const queue of queues) {
      const question = queue[round];
      if (question && !out.includes(question) && out.length < count) {
        out.push(question);
        added = true;
      }
    }
    if (!added) break;
  }
  return out;
}

function Results({ response }: { response: SearchResponse }) {
  return (
    <div className='grid gap-2'>
      <div className='flex flex-wrap items-center gap-1 text-xs text-muted-foreground'>
        <span>
          Puntaje mínimo usado: {response.thresholdUsed}. Con Amazon Titan es normal que los
          puntajes buenos ronden entre 0,3 y 0,6.
        </span>
        <HelpTip content={HELP.minScore} label='Ayuda: puntaje mínimo' />
        <HelpTip content={HELP.score} label='Ayuda: puntaje de cada resultado' />
      </div>
      {response.results.length === 0 ? (
        <p className='text-sm text-muted-foreground'>
          Sin resultados: el agente diría que no tiene información sobre esto.
        </p>
      ) : (
        <ul className='grid gap-2'>
          {response.results.map(result => (
            <li key={result.fragmentId} className='rounded-lg border border-border p-3'>
              <p className='text-xs text-muted-foreground'>
                {result.documentTitle} · {result.section} · puntaje {result.score.toFixed(3)}
              </p>
              <p className='whitespace-pre-wrap text-sm'>{result.text}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Run = { question: string; response: SearchResponse | null; error: boolean };

export function KnowledgeSearch({ documents = [] }: { documents?: KnowledgeDocument[] }) {
  const [query, setQuery] = useState('');
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [running, setRunning] = useState(false);

  const publishedIds = documents
    .filter(doc => doc.counts.published > 0)
    .map(doc => doc.id)
    .join(',');

  useEffect(() => {
    if (!publishedIds) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    void Promise.all(
      publishedIds.split(',').map(id => listFragments(id, { state: 'published' }).catch(() => []))
    ).then(lists => {
      if (!cancelled) setSuggestions(suggestQuestions(lists));
    });
    return () => {
      cancelled = true;
    };
  }, [publishedIds]);

  const search = async (text = query) => {
    setBusy(true);
    try {
      setResponse(await searchKnowledge({ query: text.trim() }));
    } catch (err) {
      failToast(err, 'No se pudo buscar');
    } finally {
      setBusy(false);
    }
  };

  const pick = (question: string) => {
    setQuery(question);
    setRuns(null);
    void search(question);
  };

  const runAll = async () => {
    setRunning(true);
    setResponse(null);
    const done: Run[] = [];
    setRuns(done);
    for (const question of suggestions) {
      try {
        done.push({ question, response: await searchKnowledge({ query: question }), error: false });
      } catch {
        done.push({ question, response: null, error: true });
      }
      setRuns([...done]);
    }
    setRunning(false);
  };

  const answered = runs?.filter(run => run.response && run.response.results.length > 0).length ?? 0;

  return (
    <section className={CARD_CLASS}>
      <div>
        <div className='flex items-center gap-1'>
          <h2 className='text-base font-semibold text-foreground'>Probar una pregunta</h2>
          <HelpTip content={HELP.search} label='Ayuda: probar una pregunta' />
        </div>
        <p className='text-xs text-muted-foreground'>
          Escribe lo que preguntaría un cliente. Verás qué textos de tus documentos publicados
          usaría el agente para responder. Si no sale ninguno, el agente dirá que no tiene
          información.
        </p>
      </div>

      {suggestions.length > 0 && (
        <div className='grid gap-2 rounded-lg border border-border p-3'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <div>
              <p className='text-sm font-medium text-foreground'>Preguntas sugeridas</p>
              <p className='text-xs text-muted-foreground'>
                Salen de lo que ya publicaste. Pulsa una para probarla o prueba todas juntas.
              </p>
            </div>
            <Button size='sm' onClick={() => void runAll()} disabled={running || busy}>
              <Play className='h-4 w-4' />{' '}
              {running ? 'Probando…' : `Probar las ${suggestions.length} preguntas`}
            </Button>
          </div>
          <div className='flex flex-wrap gap-2'>
            {suggestions.map(question => (
              <Button
                key={question}
                variant='outline'
                size='sm'
                className='h-auto whitespace-normal py-1 text-left'
                disabled={running || busy}
                onClick={() => pick(question)}
              >
                {question}
              </Button>
            ))}
          </div>
        </div>
      )}

      <form
        className='flex flex-wrap items-end gap-2'
        onSubmit={event => {
          event.preventDefault();
          if (query.trim()) {
            setRuns(null);
            void search();
          }
        }}
      >
        <div className='grid min-w-64 flex-1 gap-1.5'>
          <Label htmlFor='search-query'>Pregunta</Label>
          <Input id='search-query' value={query} onChange={event => setQuery(event.target.value)} />
        </div>
        <Button type='submit' disabled={busy || running || !query.trim()}>
          <Search className='h-4 w-4' /> Buscar
        </Button>
      </form>

      {runs && runs.length > 0 && (
        <div className='grid gap-2'>
          <p className='text-sm font-medium text-foreground'>
            {running
              ? `Probando… ${runs.length} de ${suggestions.length}`
              : `${answered} de ${runs.length} preguntas encontraron texto publicado`}
          </p>
          <ul className='grid gap-2'>
            {runs.map(run => {
              const top = run.response?.results[0];
              return (
                <li key={run.question} className='rounded-lg border border-border p-3'>
                  <p className='text-sm font-medium'>{run.question}</p>
                  {run.error ? (
                    <p className='text-xs text-destructive'>No se pudo buscar.</p>
                  ) : top ? (
                    <>
                      <p className='text-xs text-muted-foreground'>
                        {top.documentTitle} · {top.section} · puntaje {top.score.toFixed(3)}
                      </p>
                      <p className='line-clamp-3 whitespace-pre-wrap text-sm'>{top.text}</p>
                    </>
                  ) : (
                    <p className='text-xs text-muted-foreground'>
                      Sin resultados: el agente diría que no tiene información.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {response && <Results response={response} />}
    </section>
  );
}
