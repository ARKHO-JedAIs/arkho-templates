import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { MAX_ATTACHMENTS, checkAttachment, toPending } from '../services/attachments';
import type { ChatCapabilities, PendingAttachment } from '../types';

/**
 * The files the user chose and has not sent yet: from the picker, a drop or a paste.
 * Each one is checked against what the backend accepts, and the ones that do not
 * fit are explained, not silently dropped.
 */
export function useAttachments(capabilities: ChatCapabilities) {
  const [items, setItems] = useState<PendingAttachment[]>([]);

  const addFiles = useCallback(
    (files: Iterable<File>) => {
      const accepted: PendingAttachment[] = [];
      const list = [...files];
      const room = MAX_ATTACHMENTS - items.length;
      for (const file of list) {
        const check = checkAttachment(file, capabilities);
        if (!check.ok) {
          toast.error(check.error);
          continue;
        }
        if (accepted.length >= room) {
          toast.error(`Puedes enviar hasta ${MAX_ATTACHMENTS} archivos por mensaje.`);
          break;
        }
        accepted.push(toPending(file, file.name || 'archivo', check));
      }
      if (accepted.length > 0) setItems(existing => [...existing, ...accepted]);
    },
    [capabilities, items.length]
  );

  const remove = useCallback((id: string) => {
    setItems(existing => {
      const gone = existing.find(item => item.id === id);
      if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
      return existing.filter(item => item.id !== id);
    });
  }, []);

  /** The files went into a message: they stay alive for its preview. */
  const clear = useCallback(() => setItems([]), []);

  return { items, addFiles, remove, clear, full: items.length >= MAX_ATTACHMENTS };
}
