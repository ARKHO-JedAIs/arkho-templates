import type { AppSection, SectionIcon } from '@/app/sections';
import { menuIcon } from './menuIcons';
import { plain, sameName, type LayoutNode, type MenuLayout } from './menuLayout';

/** Menus the code names that come with an icon of their own (the sidebar's Configuración gear). */
const CODE_GROUP_ICONS: Record<string, string> = { configuracion: 'settings' };

export interface PageEntry {
  id: string;
  label: string;
  /** The icon an administrator chose, by name; null while the page keeps its own. */
  icon?: string | null;
  /** The icon `section.tsx` gives the page, shown while none is chosen. */
  defaultIcon?: SectionIcon;
}

/** What the sidebar and the permission table list: a loose page, or a menu with its pages. */
export type MenuNode =
  | { kind: 'page'; page: PageEntry }
  | { kind: 'group'; id: string; title: string; icon: string | null; pages: PageEntry[] };

type GroupNode = Extract<MenuNode, { kind: 'group' }>;

/**
 * The menu as it stands: the saved layout first, then every page of the code the layout does not
 * know yet (a page added after it was saved), in the sidebar's order. A new page joins the menu
 * its `section.tsx` names, when one exists; otherwise it lands at the end. With no saved layout
 * this is just what the code declares. `catalog` adds the pages only the backend knows.
 */
export function resolveMenu(
  sections: AppSection[],
  catalog: { id: string; label: string }[],
  layout: MenuLayout | null
): MenuNode[] {
  const pages = new Map<string, PageEntry>();
  for (const section of sections) {
    if (section.menu && !pages.has(section.menu)) {
      pages.set(section.menu, {
        id: section.menu,
        label: section.label,
        icon: layout?.pageIcons?.[section.menu] ?? null,
        defaultIcon: section.icon,
      });
    }
  }

  const tree: MenuNode[] = [];
  const placed = new Set<string>();
  const take = (id: string): PageEntry | null => {
    const page = pages.get(id);
    if (!page || placed.has(id)) return null;
    placed.add(id);
    return page;
  };

  for (const node of layout?.nodes ?? []) {
    if (node.type === 'page') {
      const page = take(node.id);
      if (page) tree.push({ kind: 'page', page });
    } else {
      tree.push({
        kind: 'group',
        id: node.id,
        title: node.name,
        icon: node.icon,
        pages: node.children.flatMap(id => take(id) ?? []),
      });
    }
  }

  for (const section of sections) {
    const page = section.menu ? take(section.menu) : null;
    if (!page) continue;
    // With an arrangement saved, a page it does not know yet lands at the top level: the
    // administrator decides in the menu structure whether it goes inside a menu.
    if (!section.group || layout) {
      tree.push({ kind: 'page', page });
      continue;
    }
    const group = tree.find(
      (node): node is GroupNode => node.kind === 'group' && sameName(node.title, section.group!)
    );
    if (group) group.pages.push(page);
    else {
      tree.push({
        kind: 'group',
        id: `code:${section.group}`,
        title: section.group,
        icon: CODE_GROUP_ICONS[plain(section.group)] ?? null,
        pages: [page],
      });
    }
  }

  for (const item of catalog) {
    if (!placed.has(item.id) && !pages.has(item.id)) {
      placed.add(item.id);
      tree.push({ kind: 'page', page: { id: item.id, label: item.label } });
    }
  }
  return tree;
}

/** The tree as a layout that can be edited and saved. */
export function treeToLayout(tree: MenuNode[]): MenuLayout {
  const pageIcons: Record<string, string> = {};
  for (const node of tree) {
    for (const page of node.kind === 'page' ? [node.page] : node.pages) {
      if (page.icon) pageIcons[page.id] = page.icon;
    }
  }
  return {
    nodes: tree.map((node): LayoutNode =>
      node.kind === 'page'
        ? { type: 'page', id: node.page.id }
        : {
            type: 'group',
            id: node.id,
            name: node.title,
            icon: node.icon ?? 'folder',
            children: node.pages.map(page => page.id),
          }
    ),
    ...(Object.keys(pageIcons).length > 0 ? { pageIcons } : {}),
  };
}

/**
 * The sections with the group and order of the saved layout, for the sidebar. Sections without a
 * `menu` id are not part of the layout and keep what their `section.tsx` says.
 */
export function layoutSections(
  sections: AppSection[],
  layout: MenuLayout | null
): { sections: AppSection[]; groupIcons: Record<string, string> } {
  if (!layout) return { sections, groupIcons: {} };

  const tree = resolveMenu(sections, [], layout);
  const position = new Map<string, { group: string | undefined; order: number }>();
  const groupIcons: Record<string, string> = {};
  let order = 0;
  for (const node of tree) {
    if (node.kind === 'page') {
      position.set(node.page.id, { group: undefined, order: (order += 10) });
      continue;
    }
    if (node.icon) groupIcons[node.title] = node.icon;
    for (const page of node.pages) {
      position.set(page.id, { group: node.title, order: (order += 10) });
    }
  }

  const arranged = sections.map(section => {
    const at = section.menu ? position.get(section.menu) : undefined;
    if (!at) return section;
    const icon = menuIcon(layout.pageIcons?.[section.menu!]);
    return { ...section, group: at.group, order: at.order, ...(icon ? { icon } : {}) };
  });
  return {
    sections: arranged.sort(
      (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.label.localeCompare(b.label)
    ),
    groupIcons,
  };
}
