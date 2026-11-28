import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { t } from '../lib/i18n';

/** The image tools: Badr's own (generate_image) and the Codex runtime's native one. */
export const IMAGE_TOOL_NAMES = new Set(['generate_image', 'image_generation']);

const RATIO: Record<string, string> = { square: '1 / 1', portrait: '3 / 4', landscape: '16 / 9', story: '9 / 16' };
const WIDTH: Record<string, string> = { square: '340px', portrait: '300px', landscape: '420px', story: '240px' };

/**
 * While a Bot draws a picture, its frame is already in the chat at the size it will have: soft colours drift under
 * a frosted layer, a light sweeps across, and a line fills slowly with the seconds counted. When the picture
 * arrives it takes this place and comes into focus (see MessagePhotos).
 */
export function ImageDrawing({ size, since }: { size?: string; since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const key = size && RATIO[size] ? size : 'square';
  const secs = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <div className="image-drawing" role="status" aria-label={t('Drawing the picture…')}
      style={{ ['--ar' as string]: RATIO[key], ['--w' as string]: WIDTH[key], ['--start' as string]: `-${Math.min(secs, 30)}s` }}>
      <div className="image-drawing__paint" aria-hidden><span /><span /><span /></div>
      <div className="image-drawing__frost" aria-hidden />
      <div className="image-drawing__label">
        <Sparkles size={14} strokeWidth={2.2} aria-hidden />
        <span>{t('Drawing the picture…')}</span>
        <time>{secs}s</time>
      </div>
      <div className="image-drawing__line" aria-hidden />
    </div>
  );
}
