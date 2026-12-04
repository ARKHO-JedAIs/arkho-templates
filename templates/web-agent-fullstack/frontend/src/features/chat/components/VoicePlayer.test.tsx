import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Transcript } from './Transcript';
import { VoicePlayer, clock, waveform } from './VoicePlayer';

describe('VoicePlayer', () => {
  it('draws the same waveform for the same file, whatever its signed URL', () => {
    const bars = waveform('https://bucket/outbound/a.mp3');
    expect(bars).toHaveLength(40);
    expect(bars.every(height => height >= 0.15 && height <= 1)).toBe(true);
    expect(waveform('https://bucket/outbound/a.mp3')).toEqual(bars);
    expect(waveform('https://bucket/outbound/b.mp3')).not.toEqual(bars);
  });

  it('shows times as minutes and seconds', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(75.4)).toBe('1:15');
    expect(clock(Number.NaN)).toBe('0:00');
  });

  it('shows the speed in the microphone place once it plays, and cycles 1x, 1,5x, 2x', () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const { container } = render(
      <VoicePlayer
        url='https://bucket/a.mp3?X-Amz=1'
        voice
        onReady={vi.fn()}
        onError={vi.fn()}
        footer={<time>10:24</time>}
      />
    );
    expect(screen.queryByRole('button', { name: /Velocidad/ })).toBeNull();
    expect(screen.getByText('10:24')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reproducir' }));
    expect(play).toHaveBeenCalled();
    fireEvent.play(container.querySelector('audio')!);
    fireEvent.click(screen.getByRole('button', { name: 'Velocidad 1x' }));
    expect(screen.getByRole('button', { name: 'Velocidad 1.5x' }).textContent).toBe('1,5×');
    expect(screen.getByRole('button', { name: 'Pausar' })).toBeTruthy();
    play.mockRestore();
  });
});

describe('Transcript', () => {
  it('stays hidden until asked for', () => {
    render(<Transcript text='Hola, necesito ayuda con una consulta.' />);
    expect(screen.queryByText(/necesito ayuda/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Ver transcripción/ }));
    expect(screen.getByText(/necesito ayuda con una consulta/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Ocultar transcripción/ })).toBeTruthy();
  });
});
