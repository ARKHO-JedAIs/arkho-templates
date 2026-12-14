import { describe, expect, it } from 'vitest';
import { safeMediaUrl, toChatMessage } from './mappers';

const withMedia = (url: unknown) =>
  toChatMessage({
    phone: '56911111111',
    date: '2026-10-01T10:00:00.000Z',
    direction: 'inbound',
    message_id: 'wamid.1',
    type: 'image',
    media: { url, mimeType: 'image/jpeg' },
  });

describe('safeMediaUrl', () => {
  it('keeps signed https links, blob previews and data media', () => {
    expect(safeMediaUrl('https://bucket.s3.amazonaws.com/a.jpg?X-Amz=1')).toBe(
      'https://bucket.s3.amazonaws.com/a.jpg?X-Amz=1'
    );
    expect(safeMediaUrl('blob:http://localhost/abc')).toBe('blob:http://localhost/abc');
    expect(safeMediaUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
  });

  it('drops every other scheme', () => {
    for (const url of [
      'javascript:alert(1)',
      'http://example.com/a.jpg',
      'file:///etc/passwd',
      'data:text/html,<script>alert(1)</script>',
      '//example.com/a.jpg',
      '',
      null,
      42,
    ]) {
      expect(safeMediaUrl(url)).toBeNull();
    }
  });
});

describe('toChatMessage media', () => {
  it('maps a safe media url', () => {
    expect(withMedia('https://example.com/a.jpg')?.media?.url).toBe('https://example.com/a.jpg');
  });

  it('drops an unsafe media url instead of passing it to the view', () => {
    expect(withMedia('javascript:alert(1)')?.media?.url).toBeNull();
  });
});
