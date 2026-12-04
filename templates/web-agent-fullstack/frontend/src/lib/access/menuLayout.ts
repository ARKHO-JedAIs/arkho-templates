/**
 * The shape of the sidebar as an administrator arranged it: main menus (groups) made on the
 * Roles y permisos screen, with the pages inside them, and the loose pages at the top level.
 * It overrides the `group` and `order` each `section.tsx` declares; with none saved, the code wins.
 */
export type LayoutNode =
  | { type: 'page'; id: string }
  | { type: 'group'; id: string; name: string; icon: string; children: string[] };

export interface MenuLayout {
  nodes: LayoutNode[];
  /** The icon chosen for a page, by page id; a page not listed keeps the one its `section.tsx` has. */
  pageIcons?: Record<string, string>;
}

/** A dragged or targeted row: `page:<menu id>` or `group:<group id>`. */
export type LayoutKey = `page:${string}` | `group:${string}`;

/** Where a dragged row lands relative to the one under it. */
export type DropPosition = 'before' | 'after' | 'inside';

/** The end of the top level: a drop zone below the last row. */
export const ROOT_END = 'root:end';

export const pageKey = (id: string): LayoutKey => `page:${id}`;
export const groupKey = (id: string): LayoutKey => `group:${id}`;

const clone = (layout: MenuLayout): MenuLayout => structuredClone(layout);

export const plain = (text: string) =>
  text.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

export const sameName = (a: string, b: string) => plain(a) === plain(b);

type Container = 'root' | string;

/** Where a row is: the top level or a group, and its index there. */
function locate(
  layout: MenuLayout,
  key: LayoutKey
): { container: Container; index: number } | null {
  const [type, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  if (type === 'group') {
    const index = layout.nodes.findIndex(node => node.type === 'group' && node.id === id);
    return index < 0 ? null : { container: 'root', index };
  }
  const rootIndex = layout.nodes.findIndex(node => node.type === 'page' && node.id === id);
  if (rootIndex >= 0) return { container: 'root', index: rootIndex };
  for (const node of layout.nodes) {
    if (node.type !== 'group') continue;
    const index = node.children.indexOf(id);
    if (index >= 0) return { container: node.id, index };
  }
  return null;
}

/** Takes a row out of the layout and returns it, so it can be put somewhere else. */
function detach(layout: MenuLayout, key: LayoutKey): LayoutNode | string | null {
  const at = locate(layout, key);
  if (!at) return null;
  if (at.container === 'root') return layout.nodes.splice(at.index, 1)[0] ?? null;
  const group = layout.nodes.find(node => node.type === 'group' && node.id === at.container);
  return group?.type === 'group' ? (group.children.splice(at.index, 1)[0] ?? null) : null;
}

/** The id of a page whether it was a loose node or a child of a group. */
const pageIdOf = (moved: LayoutNode | string): string | null =>
  typeof moved === 'string' ? moved : moved.type === 'page' ? moved.id : null;

function insertPage(layout: MenuLayout, id: string, container: Container, index: number) {
  if (container === 'root') {
    layout.nodes.splice(index, 0, { type: 'page', id });
    return;
  }
  const group = layout.nodes.find(node => node.type === 'group' && node.id === container);
  if (group?.type === 'group') group.children.splice(index, 0, id);
}

/**
 * Drops a row on another, as the drag does: a page can go inside a menu, before or after another
 * page (in that page's menu or at the top level); a menu can only be placed among the top level.
 */
export function applyDrop(
  layout: MenuLayout,
  active: LayoutKey,
  over: string,
  position: DropPosition
): MenuLayout {
  if (active === over) return layout;
  const next = clone(layout);
  const activeIsGroup = active.startsWith('group:');

  // Resolve the target before moving anything, because the move shifts indexes.
  let targetContainer: Container = 'root';
  let anchor: LayoutKey | null = null;
  let place: 'before' | 'after' | 'end' = 'end';

  if (over !== ROOT_END) {
    const overKey = over as LayoutKey;
    const at = locate(next, overKey);
    if (!at) return layout;
    if (overKey.startsWith('group:')) {
      if (!activeIsGroup && position === 'inside') {
        targetContainer = overKey.slice('group:'.length);
        place = 'end';
      } else {
        anchor = overKey;
        place = position === 'before' ? 'before' : 'after';
      }
    } else if (at.container === 'root') {
      anchor = overKey;
      place = position === 'before' ? 'before' : 'after';
    } else if (activeIsGroup) {
      // A menu cannot go inside another: it lands next to the menu that holds that page.
      anchor = groupKey(at.container);
      if (anchor === active) return layout;
      place = 'after';
    } else {
      targetContainer = at.container;
      anchor = overKey;
      place = position === 'before' ? 'before' : 'after';
    }
  }

  const moved = detach(next, active);
  if (moved === null) return layout;

  const list = (): number => {
    if (targetContainer === 'root') return next.nodes.length;
    const group = next.nodes.find(node => node.type === 'group' && node.id === targetContainer);
    return group?.type === 'group' ? group.children.length : 0;
  };
  let index = list();
  if (anchor && place !== 'end') {
    const at = locate(next, anchor);
    if (!at) return layout;
    index = place === 'before' ? at.index : at.index + 1;
  }

  if (activeIsGroup) {
    if (typeof moved === 'string' || moved.type !== 'group') return layout;
    next.nodes.splice(Math.min(index, next.nodes.length), 0, moved);
  } else {
    const id = pageIdOf(moved);
    if (!id) return layout;
    insertPage(next, id, targetContainer, index);
  }
  return next;
}

/** Sends a page to the end of a menu, or to the top level when `groupId` is null. */
export function movePageTo(layout: MenuLayout, pageId: string, groupId: string | null): MenuLayout {
  return applyDrop(layout, pageKey(pageId), groupId ? groupKey(groupId) : ROOT_END, 'inside');
}

/** One place up (-1) or down (+1) among its siblings. */
export function shift(layout: MenuLayout, key: LayoutKey, delta: -1 | 1): MenuLayout {
  const at = locate(layout, key);
  if (!at) return layout;
  const next = clone(layout);
  const list: unknown[] | null =
    at.container === 'root'
      ? next.nodes
      : (() => {
          const group = next.nodes.find(node => node.type === 'group' && node.id === at.container);
          return group?.type === 'group' ? group.children : null;
        })();
  if (!list) return layout;
  const target = at.index + delta;
  if (target < 0 || target >= list.length) return layout;
  [list[at.index], list[target]] = [list[target], list[at.index]];
  return next;
}

/** Sets the icon of a page, or goes back to the one the code gives it with `null`. */
export function setPageIcon(layout: MenuLayout, pageId: string, icon: string | null): MenuLayout {
  const next = clone(layout);
  const icons = { ...next.pageIcons };
  if (icon) icons[pageId] = icon;
  else delete icons[pageId];
  if (Object.keys(icons).length > 0) next.pageIcons = icons;
  else delete next.pageIcons;
  return next;
}

/** A new main menu at the end of the top level, without pages yet. */
export function addGroup(layout: MenuLayout, name: string, icon: string): MenuLayout {
  const next = clone(layout);
  const slug =
    plain(name)
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'menu';
  const id = `menu-${slug}-${Date.now().toString(36)}`;
  next.nodes.push({ type: 'group', id, name: name.trim(), icon, children: [] });
  return next;
}

export function updateGroup(
  layout: MenuLayout,
  id: string,
  changes: { name: string; icon: string }
): MenuLayout {
  const next = clone(layout);
  const group = next.nodes.find(node => node.type === 'group' && node.id === id);
  if (group?.type === 'group') {
    group.name = changes.name.trim();
    group.icon = changes.icon;
  }
  return next;
}

/** Removes a menu: its pages stay, at the top level, where the menu was. */
export function removeGroup(layout: MenuLayout, id: string): MenuLayout {
  const next = clone(layout);
  const index = next.nodes.findIndex(node => node.type === 'group' && node.id === id);
  const group = next.nodes[index];
  if (index < 0 || group?.type !== 'group') return layout;
  next.nodes.splice(
    index,
    1,
    ...group.children.map((child): LayoutNode => ({ type: 'page', id: child }))
  );
  return next;
}
