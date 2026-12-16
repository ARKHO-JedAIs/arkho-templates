import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ModelPanel } from './ModelPanel';

vi.mock('../agentConfigService', () => ({ fetchModels: () => Promise.resolve([]) }));

const model = (id: string) => ({ id, temperature: 0.3, maxTokens: 4096, topP: null });

describe('ModelPanel', () => {
  it('offers temperature and Top P for models that accept them', () => {
    render(<ModelPanel model={model('us.anthropic.claude-sonnet-4-6')} onChange={vi.fn()} />);
    expect(screen.getByLabelText('Temperatura')).toBeInTheDocument();
    expect(screen.getByText('Top P (avanzado)')).toBeInTheDocument();
  });

  it('hides them for the 5.x models, which reject both', () => {
    render(<ModelPanel model={model('us.anthropic.claude-haiku-5-5')} onChange={vi.fn()} />);
    expect(screen.queryByLabelText('Temperatura')).not.toBeInTheDocument();
    expect(screen.queryByText('Top P (avanzado)')).not.toBeInTheDocument();
    expect(screen.getByText(/no admite temperatura ni Top P/)).toBeInTheDocument();
  });
});
