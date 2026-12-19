import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { HelpTip } from '@/components/HelpTip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { HELP } from '../knowledgeHelp';
import {
  fetchStore,
  saveStore,
  testStore,
  type PgStoreInput,
  type StoreStatus,
  type StoreTest,
} from '../knowledgeService';
import { CARD_CLASS } from './GuardrailParts';
import { FieldLabel, errorText, failToast } from './KnowledgeParts';

const PROVIDER_LABEL = { s3vectors: 'Amazon S3 Vectors', pgvector: 'PostgreSQL con pgvector' };
const STATUS_TEXT = { ok: 'Funcionando', error: 'Con error', not_configured: 'Sin configurar' };

export function KnowledgeStore({ canManage }: { canManage: boolean }) {
  const [store, setStore] = useState<StoreStatus | null>(null);
  const [result, setResult] = useState<StoreTest | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<PgStoreInput>({
    host: '',
    port: 5432,
    database: '',
    user: '',
    password: '',
    sslMode: 'require',
  });

  const load = useCallback(async () => {
    try {
      setStore(await fetchStore());
      setError('');
    } catch (err) {
      setError(errorText(err, 'No se pudo consultar el almacén'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const test = async () => {
    setBusy(true);
    try {
      setResult(await testStore());
    } catch (err) {
      failToast(err, 'No se pudo probar la conexión');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      const { password, ...rest } = form;
      await saveStore(password ? { ...rest, password } : rest);
      setForm(current => ({ ...current, password: '' }));
      toast.success('Conexión guardada.');
      await load();
    } catch (err) {
      failToast(err, 'No se pudo guardar la conexión');
    } finally {
      setBusy(false);
    }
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
  if (!store) return <p className='text-sm text-muted-foreground'>Cargando...</p>;

  const field = (key: 'host' | 'database' | 'user', label: string, help: string, type = 'text') => (
    <div className='grid gap-1.5'>
      <FieldLabel htmlFor={`pg-${key}`} help={help}>
        {label}
      </FieldLabel>
      <Input
        id={`pg-${key}`}
        type={type}
        value={form[key]}
        onChange={event => setForm({ ...form, [key]: event.target.value })}
      />
    </div>
  );

  return (
    <div className='grid gap-4'>
      <section className={CARD_CLASS}>
        <h2 className='text-base font-semibold text-foreground'>Almacén de vectores</h2>
        <dl className='grid gap-1 text-sm'>
          <div className='flex gap-2'>
            <dt className='text-muted-foreground'>Tipo:</dt>
            <dd>{PROVIDER_LABEL[store.provider]}</dd>
          </div>
          <div className='flex gap-2'>
            <dt className='text-muted-foreground'>Estado:</dt>
            <dd>{STATUS_TEXT[store.status]}</dd>
          </div>
          <div className='flex gap-2'>
            <dt className='text-muted-foreground'>Vectores guardados:</dt>
            <dd>{store.vectorCount ?? '-'}</dd>
          </div>
        </dl>
        <p className='text-xs text-muted-foreground'>{store.detail}</p>
        <div className='flex items-center gap-1'>
          <Button variant='outline' disabled={busy} onClick={() => void test()}>
            Probar conexión
          </Button>
          <HelpTip content={HELP.testConnection} label='Ayuda: probar conexión' />
        </div>
        {result && (
          <div className='grid gap-1 text-sm'>
            <p className={result.ok ? 'text-success-strong' : 'text-destructive-strong'}>
              {result.detail}
            </p>
            <ul className='grid gap-0.5 text-xs'>
              {result.checks.map(check => (
                <li key={check.name}>
                  {check.ok ? 'Correcto' : 'Falló'} · {check.name}: {check.detail}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {store.provider === 'pgvector' && canManage && (
        <section className={CARD_CLASS}>
          <h2 className='text-base font-semibold text-foreground'>Conexión a PostgreSQL</h2>
          <div className='grid gap-1 rounded-lg border border-warning/25 bg-warning/10 p-3 text-xs text-foreground'>
            <p>
              Un endpoint público solo es aceptable para pruebas: en producción usa una red privada.
            </p>
            <p>La conexión exige SSL; no la desactives fuera de una prueba local.</p>
            <p>
              Usa un usuario creado solo para esto, con permiso únicamente sobre la base del
              conocimiento.
            </p>
          </div>
          <div className='grid gap-3 sm:grid-cols-2'>
            {field('host', 'Servidor', HELP.pgHost)}
            <div className='grid gap-1.5'>
              <FieldLabel htmlFor='pg-port' help={HELP.pgPort}>
                Puerto
              </FieldLabel>
              <Input
                id='pg-port'
                type='number'
                value={String(form.port)}
                onChange={event => setForm({ ...form, port: Number(event.target.value) })}
              />
            </div>
            {field('database', 'Base de datos', HELP.pgDatabase)}
            {field('user', 'Usuario', HELP.pgUser)}
            <div className='grid gap-1.5'>
              <FieldLabel htmlFor='pg-password' help={HELP.pgPassword}>
                Contraseña
              </FieldLabel>
              <Input
                id='pg-password'
                type='password'
                autoComplete='new-password'
                placeholder='Déjala vacía para mantener la actual'
                value={form.password ?? ''}
                onChange={event => setForm({ ...form, password: event.target.value })}
              />
              <p className='text-xs text-muted-foreground'>
                Se guarda cifrada y nunca se vuelve a mostrar.
              </p>
            </div>
            <div className='grid gap-1.5'>
              <FieldLabel htmlFor='pg-ssl' help={HELP.pgSsl}>
                Modo SSL
              </FieldLabel>
              <Select
                id='pg-ssl'
                value={form.sslMode}
                onChange={event =>
                  setForm({ ...form, sslMode: event.target.value as PgStoreInput['sslMode'] })
                }
              >
                <option value='require'>Requerido</option>
                <option value='verify-full'>Verificar certificado</option>
                <option value='disable'>Sin SSL (solo pruebas locales)</option>
              </Select>
            </div>
          </div>
          <div>
            <Button
              disabled={busy || !form.host || !form.database || !form.user}
              onClick={() => void save()}
            >
              Guardar conexión
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
