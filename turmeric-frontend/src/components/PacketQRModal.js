import React, { useState, useCallback, useEffect } from 'react';
import { QRCodeSVG, QRCodeCanvas } from 'qrcode.react';
import QRCode from 'qrcode';
import { X, ChevronLeft, ChevronRight, Download, Printer, AlertCircle } from 'lucide-react';

/**
 * Build a safe tracking URL allowing ONLY http: or https: origins.
 * Never mints or mutates packet IDs.
 */
export function buildSafeTrackingUrl(packetId, baseUrl) {
  const candidateBase = (process.env.REACT_APP_QR_BASE_URL || baseUrl || window.location.origin).trim();
  const parsed = new URL(candidateBase);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('QR base URL must use http:// or https://.');
  }
  const cleanOrigin = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  return `${cleanOrigin}/tracking?packetId=${encodeURIComponent(String(packetId))}`;
}

/**
 * Populate a print document safely using DOM APIs ONLY (createElement, textContent,
 * setAttribute). Zero document.write(), zero HTML string interpolation, zero external
 * QR services, and zero inline <script> injection.
 */
export function populatePrintDocument(doc, items) {
  doc.title = 'HaldiChain – Packet QR Codes';

  // Clear body safely
  while (doc.head.firstChild) doc.head.removeChild(doc.head.firstChild);
  while (doc.body.firstChild) doc.body.removeChild(doc.body.firstChild);

  const meta = doc.createElement('meta');
  meta.setAttribute('charset', 'utf-8');
  doc.head.appendChild(meta);

  const title = doc.createElement('title');
  title.textContent = 'HaldiChain – Packet QR Codes';
  doc.head.appendChild(title);

  const style = doc.createElement('style');
  style.textContent = [
    'body { font-family: system-ui, -apple-system, sans-serif; margin: 24px; color: #2b2118; }',
    'h1 { font-size: 18px; margin: 0 0 6px; }',
    '.sub { font-size: 12px; color: #6b5e51; margin: 0 0 18px; }',
    '.grid { display: flex; flex-wrap: wrap; gap: 16px; }',
    '.qr-item { border: 1px solid #dfd3c3; border-radius: 10px; padding: 12px; text-align: center; width: 200px; break-inside: avoid; }',
    '.qr-item img { display: block; margin: 0 auto 8px; }',
    '.pid { font-family: monospace; font-weight: 700; font-size: 11px; margin: 0 0 4px; word-break: break-all; }',
    '.url { font-size: 9px; color: #6b5e51; margin: 0; word-break: break-all; }',
  ].join('\n');
  doc.head.appendChild(style);

  const heading = doc.createElement('h1');
  heading.textContent = `HaldiChain – Packet QR Codes (${items.length} packet${items.length !== 1 ? 's' : ''})`;
  doc.body.appendChild(heading);

  const sub = doc.createElement('p');
  sub.className = 'sub';
  sub.textContent = 'Scan with any phone camera to verify packet origin and quality.';
  doc.body.appendChild(sub);

  const grid = doc.createElement('div');
  grid.className = 'grid';

  for (const item of items) {
    const card = doc.createElement('div');
    card.className = 'qr-item';

    const img = doc.createElement('img');
    img.setAttribute('src', item.dataUrl);
    img.setAttribute('alt', `QR code for packet ${item.packetId}`);
    img.setAttribute('width', '160');
    img.setAttribute('height', '160');
    card.appendChild(img);

    const pid = doc.createElement('p');
    pid.className = 'pid';
    pid.textContent = item.packetId;
    card.appendChild(pid);

    const urlP = doc.createElement('p');
    urlP.className = 'url';
    urlP.textContent = item.url;
    card.appendChild(urlP);

    grid.appendChild(card);
  }

  doc.body.appendChild(grid);
}

/**
 * PacketQRModal
 * Props:
 *   packetIds  – string[]   existing packet IDs (never mints new IDs)
 *   baseUrl    – string     optional app base URL
 *   onClose    – () => void
 */
const PacketQRModal = ({ packetIds = [], baseUrl, onClose }) => {
  const [index, setIndex] = useState(0);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setIndex(0);
  }, [packetIds.length]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && onClose) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const trackingUrl = useCallback(
    (id) => buildSafeTrackingUrl(id, baseUrl),
    [baseUrl]
  );

  if (!packetIds.length) return null;

  const safeIndex = Math.min(index, packetIds.length - 1);
  const current = packetIds[safeIndex];
  const total = packetIds.length;

  let currentUrl = '';
  let urlError = '';
  try {
    currentUrl = trackingUrl(current);
  } catch (err) {
    urlError = err.message || 'Invalid tracking URL configuration.';
  }

  /* ── Download current QR as local PNG ───────────────────── */
  const handleDownload = () => {
    setError('');
    const canvas = document.getElementById('qr-download-canvas');
    if (!canvas) {
      setError('QR canvas is not ready yet. Please try again.');
      return;
    }
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `QR-${String(current).replace(/[^a-zA-Z0-9._-]/g, '_')}.png`;
    a.click();
  };

  /* ── Safe Local Print All QRs (zero XSS, zero external service) ── */
  const handlePrintAll = async () => {
    setError('');
    setPrinting(true);
    try {
      const items = await Promise.all(
        packetIds.map(async (id) => {
          const url = trackingUrl(id);
          const dataUrl = await QRCode.toDataURL(url, {
            width: 320,
            errorCorrectionLevel: 'H',
            margin: 2,
          });
          return { packetId: String(id), url, dataUrl };
        })
      );

      const win = window.open('', '_blank', 'width=900,height=700');
      if (!win) {
        setError('Pop-up window was blocked by your browser. Please allow pop-ups to print QR labels.');
        return;
      }

      populatePrintDocument(win.document, items);
      win.focus();
      setTimeout(() => {
        try { win.print(); } catch (_) {}
      }, 150);
    } catch (err) {
      setError(err.message || 'Failed to generate printable QR codes locally.');
    } finally {
      setPrinting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-60 p-4"
      onClick={(e) => e.target === e.currentTarget && onClose?.()}
    >
      <div className="bg-cream border border-cream rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between bg-gradient-leaf px-6 py-4">
          <div>
            <h2 id="qr-modal-title" className="font-display text-white font-semibold text-xl">
              Packet QR Codes
            </h2>
            <p className="text-green-100 text-xs">
              {total} existing packet{total !== 1 ? 's' : ''} · rendered locally
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close QR modal"
            className="text-white hover:bg-white hover:bg-opacity-20 p-1.5 rounded-lg transition"
          >
            <X size={20} />
          </button>
        </div>

        {/* QR display */}
        <div className="p-6 flex flex-col items-center gap-4">
          {(error || urlError) && (
            <div role="alert" className="w-full p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
              <AlertCircle size={15} className="flex-shrink-0 mt-0.5" />
              <span>{error || urlError}</span>
            </div>
          )}

          {currentUrl && (
            <>
              <div className="bg-white border border-cream rounded-2xl p-4 shadow-soft">
                <QRCodeSVG
                  value={currentUrl}
                  size={200}
                  level="H"
                  includeMargin={true}
                />
              </div>

              {/* Hidden canvas for PNG download */}
              <div className="hidden">
                <QRCodeCanvas
                  id="qr-download-canvas"
                  value={currentUrl}
                  size={400}
                  level="H"
                  includeMargin={true}
                />
              </div>
            </>
          )}

          <div className="text-center w-full">
            <p className="text-xs text-muted uppercase tracking-wider mb-1">Packet ID</p>
            <p className="font-mono font-semibold text-cream-foreground text-sm break-all">{current}</p>
            {currentUrl && (
              <p className="text-xs text-muted mt-1 break-all">{currentUrl}</p>
            )}
          </div>

          {total > 1 && (
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => setIndex((i) => Math.max(0, i - 1))}
                disabled={safeIndex === 0}
                aria-label="Previous packet QR"
                className="haldi-btn-secondary py-1.5 px-2.5"
              >
                <ChevronLeft size={18} />
              </button>
              <span className="text-sm text-cream-foreground font-medium min-w-[70px] text-center">
                {safeIndex + 1} / {total}
              </span>
              <button
                type="button"
                onClick={() => setIndex((i) => Math.min(total - 1, i + 1))}
                disabled={safeIndex === total - 1}
                aria-label="Next packet QR"
                className="haldi-btn-secondary py-1.5 px-2.5"
              >
                <ChevronRight size={18} />
              </button>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="px-6 pb-6 flex gap-3">
          <button
            type="button"
            onClick={handleDownload}
            disabled={!currentUrl}
            className="haldi-btn-primary flex-1 py-2.5"
          >
            <Download size={16} /> Download PNG
          </button>
          <button
            type="button"
            onClick={handlePrintAll}
            disabled={printing || Boolean(urlError)}
            className="haldi-btn-saffron flex-1 py-2.5"
          >
            <Printer size={16} /> {printing ? 'Preparing…' : 'Print All'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default PacketQRModal;
