import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragMoveEvent,
} from '@dnd-kit/core';
import {
  ArrowDown,
  ArrowUp,
  Folder,
  GripVertical,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { menuIcon } from '@/lib/access/menuIcons';
import {
  ROOT_END,
  addGroup,
  applyDrop,
  groupKey,
  movePageTo,
  pageKey,
  removeGroup,
  setPageIcon,
  shift,
  updateGroup,
  type DropPosition,
  type LayoutKey,
  type LayoutNode,
  type MenuLayout,
} from '@/lib/access/menuLayout';
import { treeToLayout, type MenuNode, type PageEntry } from '@/lib/access/menuTree';
import { cn } from '@/lib/utils';
import { IconSelect } from './IconSelect';
import { MenuGroupDrawer, type MenuGroupValues } from './MenuGroupDrawer';

type GroupLayoutNode = Extract<LayoutNode, { type: 'group' }>;

interface MenuStructureProps {
  /** The menu as it stands now (saved layout, or what the code declares). */
  tree: MenuNode[];
  /** Whether a layout is saved: only then there is something to go back from. */
  customized: boolean;
  onSave: (layout: MenuLayout) => Promise<void>;
  onReset: () => Promise<void>;
}

/** The pointer decides first; with it outside every row, the nearest one. */
const collision: CollisionDetection = args => {
  const within = pointerWithin(args);
  return within.length > 0 ? within : closestCenter(args);
};

export function MenuStructure({ tree, customized, onSave, onReset }: MenuStructureProps) {
  const baseline = useMemo(() => treeToLayout(tree), [tree]);
  const baselineJson = JSON.stringify(baseline);
  const [layout, setLayout] = useState<MenuLayout>(baseline);
  const [saving, setSaving] = useState(false);
  const [activeKey, setActiveKey] = useState<LayoutKey | null>(null);
  const [drop, setDrop] = useState<{ over: string; position: DropPosition } | null>(null);
  const [groupDrawer, setGroupDrawer] = useState<{ open: boolean; group: GroupLayoutNode | null }>({
    open: false,
    group: null,
  });

  // A save or reset reloads the screen: start again from what is stored.
  useEffect(() => {
    setLayout(JSON.parse(baselineJson) as MenuLayout);
  }, [baselineJson]);

  const labels = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of tree) {
      if (node.kind === 'page') map.set(node.page.id, node.page.label);
      else for (const page of node.pages) map.set(page.id, page.label);
    }
    return map;
  }, [tree]);

  // The icon each page has in the code, shown while none is chosen.
  const defaults = useMemo(() => {
    const map = new Map<string, PageEntry['defaultIcon']>();
    for (const node of tree) {
      for (const page of node.kind === 'page' ? [node.page] : node.pages) {
        map.set(page.id, page.defaultIcon);
      }
    }
    return map;
  }, [tree]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const dirty = JSON.stringify(layout) !== baselineJson;
  const groups = layout.nodes.filter((node): node is GroupLayoutNode => node.type === 'group');

  const containerOf = (pageId: string): string =>
    groups.find(group => group.children.includes(pageId))?.id ?? '';

  const onMove = (event: DragMoveEvent) => {
    const over = event.over;
    if (!over) {
      setDrop(null);
      return;
    }
    const translated = event.active.rect.current.translated;
    const centre = translated ? translated.top + translated.height / 2 : over.rect.top;
    const ratio = (centre - over.rect.top) / Math.max(over.rect.height, 1);
    const overId = String(over.id);
    const draggingGroup = String(event.active.id).startsWith('group:');

    let position: DropPosition;
    if (overId === ROOT_END) position = 'inside';
    else if (overId.startsWith('group:') && !draggingGroup) {
      // The top edge of a menu puts the page before it; anywhere else puts it inside.
      position = ratio < 0.3 ? 'before' : 'inside';
    } else position = ratio < 0.5 ? 'before' : 'after';
    setDrop({ over: overId, position });
  };

  const finish = () => {
    if (activeKey && drop)
      setLayout(current => applyDrop(current, activeKey, drop.over, drop.position));
    setActiveKey(null);
    setDrop(null);
  };

  const save = async () => {
    setSaving(true);
    try {
      await onSave(layout);
    } finally {
      setSaving(false);
    }
  };

  const reset = async () => {
    setSaving(true);
    try {
      await onReset();
    } finally {
      setSaving(false);
    }
  };

  const labelOf = (key: LayoutKey | null): string => {
    if (!key) return '';
    const id = key.slice(key.indexOf(':') + 1);
    return key.startsWith('group:')
      ? (groups.find(group => group.id === id)?.name ?? '')
      : (labels.get(id) ?? id);
  };

  const indicator = (key: string): DropPosition | null =>
    drop && drop.over === key && activeKey !== key ? drop.position : null;

  const pageRow = (id: string, nested: boolean, isFirst: boolean, isLast: boolean) => {
    const key = pageKey(id);
    const label = labels.get(id) ?? id;
    return (
      <DragRow key={key} id={key} indicator={indicator(key)} dragging={activeKey === key}>
        {handle => (
          <div
            className={cn(
              'flex items-center gap-2 rounded-lg border border-border bg-card px-2 py-1.5',
              nested && 'ml-8'
            )}
          >
            {handle(label)}
            <span className='flex-1 truncate text-sm text-foreground'>{label}</span>
            <IconSelect
              compact
              value={layout.pageIcons?.[id] ?? ''}
              fallback={defaults.get(id)}
              onChange={name => setLayout(current => setPageIcon(current, id, name))}
              onClear={() => setLayout(current => setPageIcon(current, id, null))}
              aria-label={`Ícono de ${label}`}
            />
            <select
              aria-label={`Mover ${label} a`}
              value={containerOf(id)}
              onChange={event =>
                setLayout(current => movePageTo(current, id, event.target.value || null))
              }
              className='h-8 max-w-40 rounded-md border border-input bg-background px-2 text-xs text-muted-foreground'
            >
              <option value=''>Nivel principal</option>
              {groups.map(group => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
            <ShiftButtons
              label={label}
              first={isFirst}
              last={isLast}
              onShift={delta => setLayout(current => shift(current, key, delta))}
            />
          </div>
        )}
      </DragRow>
    );
  };

  return (
    <div className='flex flex-col gap-4'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <p className='max-w-2xl text-sm text-muted-foreground'>
          Así se ve el menú lateral para todos los roles; lo que cada uno ve sigue dependiendo de
          sus permisos. Crea un menú principal y arrastra las páginas dentro de él, o suéltalas al
          mismo nivel para dejarlas sueltas. El botón de ícono de cada página cambia el que se ve en
          el menú.
        </p>
        <div className='flex flex-wrap items-center gap-2'>
          <Button variant='outline' onClick={() => setGroupDrawer({ open: true, group: null })}>
            <Plus className='h-4 w-4' aria-hidden />
            Nuevo menú
          </Button>
          {customized ? (
            <Button variant='outline' onClick={() => void reset()} disabled={saving}>
              <RotateCcw className='h-4 w-4' aria-hidden />
              Restablecer
            </Button>
          ) : null}
          <Button onClick={() => void save()} disabled={!dirty || saving}>
            <Save className='h-4 w-4' aria-hidden />
            Guardar estructura
          </Button>
        </div>
      </div>

      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        onDragStart={event => setActiveKey(String(event.active.id) as LayoutKey)}
        onDragMove={onMove}
        onDragOver={onMove}
        onDragEnd={finish}
        onDragCancel={() => {
          setActiveKey(null);
          setDrop(null);
        }}
      >
        <div className='flex flex-col gap-2 rounded-xl border border-border bg-muted/30 p-3'>
          {layout.nodes.length === 0 ? (
            <p className='py-6 text-center text-sm text-muted-foreground'>
              No hay páginas con identificador de menú.
            </p>
          ) : null}
          {layout.nodes.map((node, index) => {
            const isFirst = index === 0;
            const isLast = index === layout.nodes.length - 1;
            if (node.type === 'page') return pageRow(node.id, false, isFirst, isLast);

            const key = groupKey(node.id);
            const Icon = menuIcon(node.icon) ?? Folder;
            const state = indicator(key);
            return (
              <div key={key} className='flex flex-col gap-2'>
                <DragRow id={key} indicator={state} dragging={activeKey === key}>
                  {handle => (
                    <div
                      className={cn(
                        'flex items-center gap-2 rounded-lg border border-border bg-card px-2 py-2',
                        state === 'inside' && 'ring-2 ring-primary/60'
                      )}
                    >
                      {handle(node.name)}
                      <span className='flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary'>
                        <Icon className='h-4 w-4' aria-hidden />
                      </span>
                      <span className='flex-1 truncate text-sm font-semibold text-foreground'>
                        {node.name}
                      </span>
                      <Badge variant='outline'>
                        {node.children.length === 1
                          ? '1 página'
                          : `${node.children.length} páginas`}
                      </Badge>
                      <ShiftButtons
                        label={node.name}
                        first={isFirst}
                        last={isLast}
                        onShift={delta => setLayout(current => shift(current, key, delta))}
                      />
                      <button
                        type='button'
                        onClick={() => setGroupDrawer({ open: true, group: node })}
                        aria-label={`Editar el menú ${node.name}`}
                        className='rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground'
                      >
                        <Pencil className='h-4 w-4' aria-hidden />
                      </button>
                      <button
                        type='button'
                        onClick={() => setLayout(current => removeGroup(current, node.id))}
                        aria-label={`Quitar el menú ${node.name}`}
                        className='rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive'
                      >
                        <Trash2 className='h-4 w-4' aria-hidden />
                      </button>
                    </div>
                  )}
                </DragRow>
                {node.children.length === 0 ? (
                  <p className='ml-8 rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground'>
                    Arrastra páginas aquí, o usa “Mover a” en cada página.
                  </p>
                ) : (
                  node.children.map((child, childIndex) =>
                    pageRow(child, true, childIndex === 0, childIndex === node.children.length - 1)
                  )
                )}
              </div>
            );
          })}
          <RootEnd active={activeKey !== null} over={drop?.over === ROOT_END} />
        </div>
        <DragOverlay>
          {activeKey ? (
            <div className='rounded-lg border border-primary bg-card px-3 py-2 text-sm font-medium shadow-lg'>
              {labelOf(activeKey)}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <MenuGroupDrawer
        open={groupDrawer.open}
        onOpenChange={open => setGroupDrawer(current => ({ ...current, open }))}
        initial={
          groupDrawer.group ? { name: groupDrawer.group.name, icon: groupDrawer.group.icon } : null
        }
        takenNames={groups
          .filter(group => group.id !== groupDrawer.group?.id)
          .map(group => group.name)}
        onSubmit={(values: MenuGroupValues) =>
          setLayout(current =>
            groupDrawer.group
              ? updateGroup(current, groupDrawer.group.id, values)
              : addGroup(current, values.name, values.icon)
          )
        }
      />
    </div>
  );
}

interface DragRowProps {
  id: string;
  indicator: DropPosition | null;
  dragging: boolean;
  children: (handle: (label: string) => ReactNode) => ReactNode;
}

/** A row that can be dragged and dropped on; the line shows where the drag would land. */
function DragRow({ id, indicator, dragging, children }: DragRowProps) {
  const drag = useDraggable({ id });
  const droppable = useDroppable({ id });
  const setRef = (node: HTMLElement | null) => {
    drag.setNodeRef(node);
    droppable.setNodeRef(node);
  };

  const handle = (label: string) => (
    <button
      type='button'
      aria-label={`Arrastrar ${label}`}
      className='cursor-grab touch-none rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing'
      {...drag.attributes}
      {...drag.listeners}
    >
      <GripVertical className='h-4 w-4' aria-hidden />
    </button>
  );

  return (
    <div ref={setRef} className={cn('relative', dragging && 'opacity-40')}>
      {indicator === 'before' ? (
        <div className='absolute inset-x-0 -top-1.5 z-10 h-0.5 rounded bg-primary' />
      ) : null}
      {children(handle)}
      {indicator === 'after' ? (
        <div className='absolute inset-x-0 -bottom-1.5 z-10 h-0.5 rounded bg-primary' />
      ) : null}
    </div>
  );
}

function RootEnd({ active, over }: { active: boolean; over: boolean }) {
  const { setNodeRef } = useDroppable({ id: ROOT_END });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        'rounded-lg border border-dashed px-3 py-3 text-center text-xs text-muted-foreground transition-colors',
        active ? 'border-primary/50' : 'border-transparent',
        over && 'border-primary bg-primary/5 text-primary'
      )}
    >
      {active ? 'Suelta aquí para dejarla al nivel principal' : ' '}
    </div>
  );
}

interface ShiftButtonsProps {
  label: string;
  first: boolean;
  last: boolean;
  onShift: (delta: -1 | 1) => void;
}

function ShiftButtons({ label, first, last, onShift }: ShiftButtonsProps) {
  const base =
    'rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30';
  return (
    <span className='flex items-center'>
      <button
        type='button'
        className={base}
        disabled={first}
        onClick={() => onShift(-1)}
        aria-label={`Subir ${label}`}
      >
        <ArrowUp className='h-4 w-4' aria-hidden />
      </button>
      <button
        type='button'
        className={base}
        disabled={last}
        onClick={() => onShift(1)}
        aria-label={`Bajar ${label}`}
      >
        <ArrowDown className='h-4 w-4' aria-hidden />
      </button>
    </span>
  );
}
