import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '@/services/i18n';

const t = (key: string) => i18nService.t(key);
const INK_COLORS = ['#111827', '#1d4ed8', '#0a7659', '#dc2626'] as const;

interface PdfSignatureModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (pngDataUrl: string) => void;
}

export const PdfSignatureModal: React.FC<PdfSignatureModalProps> = ({
  open,
  onClose,
  onConfirm,
}) => {
  const [tab, setTab] = useState<'draw' | 'type'>('draw');
  const [inkColor, setInkColor] = useState<string>(INK_COLORS[0]);
  const [typedText, setTypedText] = useState('');
  const [hasStrokes, setHasStrokes] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    setHasStrokes(false);
  };

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open]);

  if (!open) return null;

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const handleConfirm = () => {
    if (tab === 'draw') {
      const canvas = canvasRef.current;
      if (!canvas || !hasStrokes) return;
      onConfirm(canvas.toDataURL('image/png'));
      return;
    }
    const text = typedText.trim();
    if (!text) return;
    const out = document.createElement('canvas');
    out.width = 640;
    out.height = 180;
    const ctx = out.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, out.width, out.height);
    ctx.fillStyle = inkColor;
    ctx.font = 'italic 62px "Snell Roundhand", "Brush Script MT", "Apple Chancery", Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, out.width / 2, out.height / 2);
    onConfirm(out.toDataURL('image/png'));
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-border bg-surface p-4 text-foreground shadow-popover"
        onClick={e => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold">{t('pdfSignModalTitle')}</h3>
          <div className="flex rounded-full bg-surface-raised p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setTab('draw')}
              className={`rounded-full px-3 py-1 font-medium ${tab === 'draw' ? 'bg-surface text-foreground shadow-sm' : 'text-muted'}`}
            >
              {t('pdfSignTabDraw')}
            </button>
            <button
              type="button"
              onClick={() => setTab('type')}
              className={`rounded-full px-3 py-1 font-medium ${tab === 'type' ? 'bg-surface text-foreground shadow-sm' : 'text-muted'}`}
            >
              {t('pdfSignTabType')}
            </button>
          </div>
        </div>

        {tab === 'draw' ? (
          <div className="overflow-hidden rounded-xl border border-border bg-white">
            <canvas
              ref={canvasRef}
              width={640}
              height={220}
              className="h-44 w-full cursor-crosshair touch-none"
              onPointerDown={e => {
                const canvas = canvasRef.current;
                const ctx = canvas?.getContext('2d');
                if (!canvas || !ctx) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                drawingRef.current = true;
                const pt = getPoint(e);
                ctx.strokeStyle = inkColor;
                ctx.lineWidth = 4.5;
                ctx.lineCap = 'round';
                ctx.lineJoin = 'round';
                ctx.beginPath();
                ctx.moveTo(pt.x, pt.y);
                setHasStrokes(true);
              }}
              onPointerMove={e => {
                if (!drawingRef.current) return;
                const ctx = canvasRef.current?.getContext('2d');
                if (!ctx) return;
                const pt = getPoint(e);
                ctx.lineTo(pt.x, pt.y);
                ctx.stroke();
              }}
              onPointerUp={() => { drawingRef.current = false; }}
            />
          </div>
        ) : (
          <div className="space-y-2.5">
            <input
              type="text"
              autoFocus
              value={typedText}
              onChange={e => setTypedText(e.target.value)}
              placeholder={t('pdfSignTypePlaceholder')}
              className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-[var(--dl-accent)] focus:outline-none"
            />
            <div
              className="flex h-28 items-center justify-center rounded-xl border border-border bg-white px-4 text-3xl italic"
              style={{
                color: inkColor,
                fontFamily: '"Snell Roundhand", "Brush Script MT", "Apple Chancery", Georgia, serif',
              }}
            >
              {typedText.trim() || 'Signature'}
            </div>
          </div>
        )}

        <div className="mt-3.5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            {INK_COLORS.map(color => (
              <button
                key={color}
                type="button"
                onClick={() => setInkColor(color)}
                className={`h-5 w-5 rounded-full border-2 ${inkColor === color ? 'scale-110 border-[var(--dl-accent)]' : 'border-black/15'}`}
                style={{ backgroundColor: color }}
              />
            ))}
            {tab === 'draw' && (
              <button
                type="button"
                onClick={clearCanvas}
                className="ml-2 rounded-full px-2.5 py-1 text-xs text-muted hover:bg-surface-raised hover:text-foreground"
              >
                {t('pdfSignClear')}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-3 py-1.5 text-xs text-muted hover:bg-surface-raised"
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              disabled={tab === 'draw' ? !hasStrokes : !typedText.trim()}
              onClick={handleConfirm}
              className="dl-btn-primary rounded-full px-3.5 py-1.5 text-xs font-medium disabled:opacity-40"
            >
              {t('pdfSignUse')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};
