import { describe, expect, it } from 'vitest';
import { groupOf } from './ChatSidebar';

const now = new Date(2026, 11, 10, 15, 0, 0);
const daysAgo = (days: number, hour = 9) => new Date(2026, 11, 10 - days, hour, 0, 0).toISOString();

describe('groupOf', () => {
  it('puts a chat in the group of the day of its last message', () => {
    expect(groupOf(daysAgo(0, 8), 'hola', now)).toBe('Hoy');
    expect(groupOf(daysAgo(1, 23), 'hola', now)).toBe('Ayer');
    expect(groupOf(daysAgo(2), 'hola', now)).toBe('Últimos 7 días');
    expect(groupOf(daysAgo(7), 'hola', now)).toBe('Últimos 7 días');
    expect(groupOf(daysAgo(8), 'hola', now)).toBe('Anteriores');
  });

  it('counts calendar days, not 24-hour spans', () => {
    // 23:00 yesterday is "Ayer" although it was only 16 hours ago.
    expect(groupOf(daysAgo(1, 23), 'hola', now)).toBe('Ayer');
  });

  it('keeps a chat with no message yet in today', () => {
    expect(groupOf(daysAgo(30), '', now)).toBe('Hoy');
  });
});
