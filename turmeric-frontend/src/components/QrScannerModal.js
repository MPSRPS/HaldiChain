import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, X, AlertCircle, RefreshCw } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

const SAFE_PACKET_ID_REGEX = /^[a-zA-Z0-9._-]{1,180}$/;

/**
 * Validate scanned QR payload and extract a safe HaldiChain Packet ID.
 * Accepts:
 *   - http(s)://.../tracking?packetId=<safeId>
 *   - Plain safe packet ID matching [a-zA-Z0-9._-]{1,180}
 * Rejects javascript:, data:, arbitrary external URLs, empty strings, or unsafe characters.
 */
export function extractPacketIdFromQr(rawText) {
  if (typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // Check URL format first
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      const fromQuery = parsed.searchParams.get('packetId');
      if (fromQuery && SAFE_PACKET_ID_REGEX.test(fromQuery.trim())) {
        return fromQuery.trim();
      }
      if (parsed.hash && parsed.hash.includes('?')) {
        const hashParams = new URLSearchParams(parsed.hash.slice(parsed.hash.indexOf('?') + 1));
        const fromHash = hashParams.get('packetId');
        if (fromHash && SAFE_PACKET_ID_REGEX.test(fromHash.trim())) {
          return fromHash.trim();
        }
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  // Plain packet ID fallback
  if (SAFE_PACKET_ID_REGEX.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function stopStream(stream) {
  if (!stream || typeof stream.getTracks !== 'function') return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch (_) {}
  }
}

/**
 * In-app Camera QR Scanner Modal.
 * - Requests camera permission ONLY when mounted (after user clicks "Scan QR").
 * - Stops all media tracks cleanly on close, scan success, or unmount.
 * - Deduplicates scans via handledRef lock.
 */
const QrScannerModal = ({ onDetected, onClose }) => {
  const { t } = useLanguage();
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const handledRef = useRef(false);
  const [status, setStatus] = useState('starting'); // starting | scanning | error
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    handledRef.current = false;

    const cleanup = () => {
      active = false;
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      stopStream(streamRef.current);
      streamRef.current = null;
    };

    const startCamera = async () => {
      if (!window.isSecureContext) {
        setStatus('error');
        setErrorMsg(t('scannerInsecure'));
        return;
      }
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setStatus('error');
        setErrorMsg(t('scannerUnsupported'));
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (!active) {
          stopStream(stream);
          return;
        }
        streamRef.current = stream;

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }
        setStatus('scanning');

        const scanFrame = () => {
          if (!active || handledRef.current) return;
          const v = videoRef.current;
          const c = canvasRef.current;
          if (v && c && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            c.width = v.videoWidth;
            c.height = v.videoHeight;
            const ctx = c.getContext('2d');
            if (ctx) {
              ctx.drawImage(v, 0, 0, c.width, c.height);
              const imgData = ctx.getImageData(0, 0, c.width, c.height);
              const decoded = jsQR(imgData.data, imgData.width, imgData.height);
              if (decoded?.data && !handledRef.current) {
                const packetId = extractPacketIdFromQr(decoded.data);
                if (packetId) {
                  handledRef.current = true;
                  cleanup();
                  onDetected(packetId);
                  return;
                }
                setErrorMsg(t('scannerInvalidQr'));
              }
            }
          }
          rafRef.current = requestAnimationFrame(scanFrame);
        };
        rafRef.current = requestAnimationFrame(scanFrame);
      } catch (err) {
        if (!active) return;
        setStatus('error');
        if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
          setErrorMsg(t('scannerPermissionDenied'));
        } else if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
          setErrorMsg(t('scannerNoCamera'));
        } else {
          setErrorMsg(t('scannerCameraError'));
        }
      }
    };

    startCamera();
    return cleanup;
  }, [onDetected, t]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('scannerTitle')}
      data-testid="qr-scanner-modal"
      className="fixed inset-0 z-50 bg-black bg-opacity-70 flex items-center justify-center p-4"
    >
      <div className="bg-cream rounded-2xl border border-cream shadow-2xl w-full max-w-md overflow-hidden">
        <div className="bg-gradient-leaf px-5 py-4 flex items-center justify-between text-white">
          <div className="flex items-center gap-2">
            <Camera size={20} />
            <h2 className="font-display text-lg font-semibold">{t('scannerTitle')}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('scannerClose')}
            className="p-1.5 rounded-lg hover:bg-white hover:bg-opacity-20"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-xs text-muted">{t('scannerHint')}</p>

          <div className="relative rounded-xl overflow-hidden bg-gray-900 aspect-square flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className="w-full h-full object-cover"
            />
            <canvas ref={canvasRef} className="hidden" />
            {status === 'starting' && (
              <div className="absolute inset-0 bg-gray-900 bg-opacity-80 flex flex-col items-center justify-center text-white gap-2 p-4 text-center">
                <RefreshCw size={24} className="animate-spin" />
                <p className="text-sm">{t('scannerStarting')}</p>
              </div>
            )}
            {status === 'scanning' && (
              <div className="pointer-events-none absolute inset-8 border-2 border-saffron rounded-2xl" />
            )}
          </div>

          {errorMsg && (
            <div role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
              <AlertCircle size={16} className="flex-shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex justify-end">
            <button type="button" onClick={onClose} className="haldi-btn-secondary">
              {t('scannerClose')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default QrScannerModal;
