import { describe, expect, it } from 'vitest';
import type { AppSection } from '@/app/sections';
import type { MenuLayout } from './menuLayout';
import { Star } from 'lucide-react';
import { layoutSections, resolveMenu, treeToLayout, type MenuNode } from './menuTree';

const section = (label: string, menu: string | undefined, group?: string, order?: number) =>
  ({ path: `/${menu ?? label}`, label, menu, group, order }) as AppSection;

const describeTree = (tree: MenuNode[]) =>
  tree.map(node =>
    node.kind === 'page' ? node.page.id : `${node.title}[${node.pages.map(p => p.id).join(',')}]`
  );

describe('resolveMenu without a saved layout', () => {
  it('follows the sidebar: a menu sits where its first page is', () => {
    const tree = resolveMenu(
      [
        section('Dashboard', 'dashboard'),
        section('Usuarios', 'users', 'Configuración'),
        section('WhatsApp', 'whatsapp'),
        section('Agente IA', 'agent', 'Configuración'),
      ],
      [],
      null
    );
    expect(describeTree(tree)).toEqual(['dashboard', 'Configuración[users,agent]', 'whatsapp']);
  });

  it('treats a menu written with other case or accents as the same one', () => {
    const tree = resolveMenu(
      [section('A', 'a', 'Configuración'), section('B', 'b', ' configuracion ')],
      [],
      null
    );
    expect(describeTree(tree)).toEqual(['Configuración[a,b]']);
  });

  it('skips sections without a menu id and repeated ids', () => {
    const tree = resolveMenu(
      [section('Interna', undefined), section('Uno', 'one'), section('Otra', 'one')],
      [],
      null
    );
    expect(describeTree(tree)).toEqual(['one']);
  });

  it('adds the pages only the backend knows after the ones in the code', () => {
    const tree = resolveMenu(
      [section('Uno', 'one')],
      [
        { id: 'one', label: 'Uno (catálogo)' },
        { id: 'legacy', label: 'Heredada' },
      ],
      null
    );
    expect(describeTree(tree)).toEqual(['one', 'legacy']);
  });

  it('gives the Configuración menu its gear', () => {
    const tree = resolveMenu([section('Uno', 'one', 'Configuración')], [], null);
    expect(tree[0]).toMatchObject({ kind: 'group', icon: 'settings' });
  });
});

describe('resolveMenu with a saved layout', () => {
  const sections = [
    section('Dashboard', 'dashboard'),
    section('Plantillas', 'templates', 'Configuración'),
    section('Usuarios', 'users', 'Configuración'),
    section('Reportes', 'reports'),
  ];
  const layout: MenuLayout = {
    nodes: [
      { type: 'group', id: 'g1', name: 'Operación', icon: 'truck', children: ['reports', 'ghost'] },
      { type: 'page', id: 'dashboard' },
    ],
  };

  it('uses the saved order and menus, and ignores pages that no longer exist', () => {
    const tree = resolveMenu(sections, [], layout);
    expect(describeTree(tree).slice(0, 2)).toEqual(['Operación[reports]', 'dashboard']);
    expect(tree[0]).toMatchObject({ kind: 'group', id: 'g1', icon: 'truck' });
  });

  it('puts a page the layout does not know at the top level, at the end', () => {
    // "templates" and "users" were added to the code after the layout was saved: whatever menu
    // their section.tsx names, they land as plain pages until someone arranges them.
    expect(describeTree(resolveMenu(sections, [], layout))).toEqual([
      'Operación[reports]',
      'dashboard',
      'templates',
      'users',
    ]);

    const withOne = resolveMenu(sections, [], {
      nodes: [
        ...layout.nodes,
        { type: 'group', id: 'g2', name: 'Configuración', icon: 'settings', children: ['users'] },
      ],
    });
    expect(describeTree(withOne)).toEqual([
      'Operación[reports]',
      'dashboard',
      'Configuración[users]',
      'templates',
    ]);
  });

  it('round trips: the editor starts from what is stored', () => {
    const tree = resolveMenu(sections, [], layout);
    expect(describeTree(resolveMenu(sections, [], treeToLayout(tree)))).toEqual(describeTree(tree));
  });
});

describe('layoutSections', () => {
  const sections = [
    section('Dashboard', 'dashboard', undefined, 10),
    section('Plantillas', 'templates', 'Configuración', 80),
    section('Interna', undefined, undefined, 5),
  ];

  it('keeps the code as is without a layout', () => {
    expect(layoutSections(sections, null).sections).toBe(sections);
  });

  it('applies the menu and order of the layout, and leaves unmanaged sections alone', () => {
    const { sections: arranged, groupIcons } = layoutSections(sections, {
      nodes: [
        { type: 'group', id: 'g1', name: 'Operación', icon: 'truck', children: ['templates'] },
        { type: 'page', id: 'dashboard' },
      ],
    });
    expect(arranged.map(s => [s.label, s.group ?? null])).toEqual([
      ['Interna', null],
      ['Plantillas', 'Operación'],
      ['Dashboard', null],
    ]);
    expect(groupIcons).toEqual({ Operación: 'truck' });
  });

  it('shows the icon chosen for a page and keeps the code icon for the rest', () => {
    const own = () => null;
    const withIcons = [
      { ...section('Dashboard', 'dashboard', undefined, 10), icon: own },
      { ...section('Biblioteca', 'library', undefined, 20), icon: own },
    ] as AppSection[];
    const layout: MenuLayout = {
      nodes: [
        { type: 'page', id: 'dashboard' },
        { type: 'page', id: 'library' },
      ],
      pageIcons: { library: 'star' },
    };
    const { sections: arranged } = layoutSections(withIcons, layout);
    expect(arranged.find(s => s.menu === 'dashboard')?.icon).toBe(own);
    expect(arranged.find(s => s.menu === 'library')?.icon).toBe(Star);
    // And the layout the screen edits carries the choice back.
    expect(treeToLayout(resolveMenu(withIcons, [], layout)).pageIcons).toEqual({ library: 'star' });
  });
});
