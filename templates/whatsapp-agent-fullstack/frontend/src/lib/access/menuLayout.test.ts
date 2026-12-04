import { describe, expect, it } from 'vitest';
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
  type MenuLayout,
} from './menuLayout';

const layout = (): MenuLayout => ({
  nodes: [
    { type: 'page', id: 'a' },
    { type: 'group', id: 'g1', name: 'Uno', icon: 'folder', children: ['b', 'c'] },
    { type: 'page', id: 'd' },
    { type: 'group', id: 'g2', name: 'Dos', icon: 'folder', children: [] },
  ],
});

/** A compact view: `a g1[b,c] d g2[]`. */
const show = (l: MenuLayout) =>
  l.nodes
    .map(node => (node.type === 'page' ? node.id : `${node.id}[${node.children.join(',')}]`))
    .join(' ');

describe('applyDrop', () => {
  it('puts a loose page inside a menu, at its end', () => {
    expect(show(applyDrop(layout(), pageKey('a'), groupKey('g1'), 'inside'))).toBe(
      'g1[b,c,a] d g2[]'
    );
  });

  it('fills an empty menu', () => {
    expect(show(applyDrop(layout(), pageKey('d'), groupKey('g2'), 'inside'))).toBe(
      'a g1[b,c] g2[d]'
    );
  });

  it('takes a page out of its menu to the same level as another page', () => {
    expect(show(applyDrop(layout(), pageKey('b'), pageKey('d'), 'after'))).toBe('a g1[c] d b g2[]');
    expect(show(applyDrop(layout(), pageKey('b'), pageKey('a'), 'before'))).toBe(
      'b a g1[c] d g2[]'
    );
  });

  it('reorders inside a menu and moves between menus', () => {
    expect(show(applyDrop(layout(), pageKey('c'), pageKey('b'), 'before'))).toBe(
      'a g1[c,b] d g2[]'
    );
    expect(show(applyDrop(layout(), pageKey('a'), pageKey('c'), 'before'))).toBe(
      'g1[b,a,c] d g2[]'
    );
  });

  it('puts a page before a menu, at the top level, from the menu edge', () => {
    expect(show(applyDrop(layout(), pageKey('d'), groupKey('g1'), 'before'))).toBe(
      'a d g1[b,c] g2[]'
    );
  });

  it('leaves a page at the end of the top level', () => {
    expect(show(applyDrop(layout(), pageKey('b'), ROOT_END, 'inside'))).toBe('a g1[c] d g2[] b');
  });

  it('moves menus among the top level only', () => {
    expect(show(applyDrop(layout(), groupKey('g2'), pageKey('a'), 'before'))).toBe(
      'g2[] a g1[b,c] d'
    );
    // Over a menu "inside" is not possible for a menu: it lands after.
    expect(show(applyDrop(layout(), groupKey('g2'), groupKey('g1'), 'inside'))).toBe(
      'a g1[b,c] g2[] d'
    );
    // Over a page inside another menu: next to that menu, never inside it.
    expect(show(applyDrop(layout(), groupKey('g2'), pageKey('b'), 'before'))).toBe(
      'a g1[b,c] g2[] d'
    );
  });

  it('ignores a menu dropped on itself or on its own pages, and unknown targets', () => {
    expect(applyDrop(layout(), groupKey('g1'), groupKey('g1'), 'inside')).toEqual(layout());
    expect(applyDrop(layout(), groupKey('g1'), pageKey('b'), 'after')).toEqual(layout());
    expect(applyDrop(layout(), pageKey('a'), 'page:nope', 'before')).toEqual(layout());
  });

  it('does not change the layout it receives', () => {
    const before = layout();
    applyDrop(before, pageKey('a'), groupKey('g1'), 'inside');
    expect(before).toEqual(layout());
  });
});

describe('the buttons of each row', () => {
  it('moves a page to a menu or back to the top level', () => {
    expect(show(movePageTo(layout(), 'a', 'g2'))).toBe('g1[b,c] d g2[a]');
    expect(show(movePageTo(layout(), 'b', null))).toBe('a g1[c] d g2[] b');
  });

  it('shifts a row one place among its siblings, and stops at the ends', () => {
    expect(show(shift(layout(), pageKey('d'), -1))).toBe('a d g1[b,c] g2[]');
    expect(show(shift(layout(), pageKey('b'), 1))).toBe('a g1[c,b] d g2[]');
    expect(shift(layout(), pageKey('a'), -1)).toEqual(layout());
    expect(shift(layout(), pageKey('c'), 1)).toEqual(layout());
  });

  it('adds, renames and removes a menu', () => {
    const added = addGroup(layout(), ' Reportes ', 'bar-chart');
    const last = added.nodes[added.nodes.length - 1];
    expect(last).toMatchObject({
      type: 'group',
      name: 'Reportes',
      icon: 'bar-chart',
      children: [],
    });
    expect(last?.type === 'group' && last.id.startsWith('menu-reportes-')).toBe(true);

    const renamed = updateGroup(layout(), 'g1', { name: 'Otro', icon: 'star' });
    expect(renamed.nodes[1]).toMatchObject({ name: 'Otro', icon: 'star', children: ['b', 'c'] });

    // Its pages stay, where the menu was.
    expect(show(removeGroup(layout(), 'g1'))).toBe('a b c d g2[]');
  });

  it('sets and clears the icon of a page without touching the arrangement', () => {
    const chosen = setPageIcon(layout(), 'b', 'star');
    expect(chosen.pageIcons).toEqual({ b: 'star' });
    expect(show(chosen)).toBe(show(layout()));
    expect(setPageIcon(chosen, 'b', null).pageIcons).toBeUndefined();
    expect(layout().pageIcons).toBeUndefined();
  });
});
