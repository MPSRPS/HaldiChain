import React, { useEffect, useRef, useMemo } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MapPin, ExternalLink } from 'lucide-react';
import { extractJourneyWaypoints } from '../utils/gps';

function buildSafePopupNode(wp) {
  const wrap = document.createElement('div');
  wrap.style.fontFamily = 'Inter, system-ui, sans-serif';
  wrap.style.fontSize = '12px';
  wrap.style.lineHeight = '1.4';
  wrap.style.color = '#2b2118';

  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.style.marginBottom = '2px';
  title.textContent = `${wp.stepNumber}. ${wp.label}`;
  wrap.appendChild(title);

  if (wp.actor) {
    const actor = document.createElement('div');
    actor.textContent = `Actor: ${wp.actor}`;
    wrap.appendChild(actor);
  }
  if (wp.date) {
    const date = document.createElement('div');
    date.textContent = `Date: ${wp.date}`;
    wrap.appendChild(date);
  }

  const coords = document.createElement('div');
  coords.style.fontFamily = 'monospace';
  coords.style.fontSize = '11px';
  coords.style.color = '#6b5e51';
  coords.style.marginTop = '3px';
  coords.textContent = wp.formatted;
  wrap.appendChild(coords);

  return wrap;
}

function createNumberedIcon(stepNumber, isRetail) {
  const bg = isRetail ? '#d97706' : '#2c623d';
  const el = document.createElement('div');
  el.textContent = String(stepNumber);
  el.style.width = '28px';
  el.style.height = '28px';
  el.style.borderRadius = '9999px';
  el.style.background = bg;
  el.style.color = '#ffffff';
  el.style.fontWeight = '700';
  el.style.fontSize = '12px';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.style.border = '2px solid #ffffff';
  el.style.boxShadow = '0 2px 6px rgba(0,0,0,0.28)';

  return L.divIcon({
    className: 'haldi-map-pin',
    html: el,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
  });
}

const JourneyMap = ({ journeyData }) => {
  const mapElRef = useRef(null);
  const mapInstanceRef = useRef(null);

  const waypoints = useMemo(() => extractJourneyWaypoints(journeyData), [journeyData]);

  useEffect(() => {
    if (!mapElRef.current || waypoints.length === 0) return undefined;

    // Defensive cleanup if re-initializing after waypoint change
    if (mapInstanceRef.current) {
      mapInstanceRef.current.remove();
      mapInstanceRef.current = null;
    }

    const map = L.map(mapElRef.current, {
      scrollWheelZoom: false,
    });
    mapInstanceRef.current = map;

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    const latLngs = waypoints.map((wp) => [wp.lat, wp.lng]);

    waypoints.forEach((wp) => {
      const marker = L.marker([wp.lat, wp.lng], {
        icon: createNumberedIcon(wp.stepNumber, wp.stageKey === 'shopkeeper'),
      }).addTo(map);
      marker.bindPopup(buildSafePopupNode(wp));
    });

    // Draw polyline ONLY when at least 2 real recorded waypoints exist
    if (latLngs.length >= 2) {
      L.polyline(latLngs, {
        color: '#e68a1e',
        weight: 4,
        opacity: 0.85,
        dashArray: '8, 6',
      }).addTo(map);
      map.fitBounds(L.latLngBounds(latLngs), { padding: [36, 36] });
    } else {
      map.setView(latLngs[0], 13);
    }

    return () => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
    };
  }, [waypoints]);

  return (
    <section className="haldi-card p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h2 className="font-display text-2xl font-semibold text-cream-foreground">
            Verified GPS Journey Map
          </h2>
          <p className="text-xs text-muted mt-0.5">
            Plots only recorded on-chain GPS checkpoints. Lines represent straight-line segments, not road routes.
          </p>
        </div>
        <span className="px-3 py-1 rounded-full text-xs font-semibold bg-yellow-50 border border-yellow-200 text-gray-800 self-start sm:self-auto">
          {waypoints.length} verified checkpoint{waypoints.length !== 1 ? 's' : ''}
        </span>
      </div>

      {waypoints.length === 0 ? (
        <div
          data-testid="journey-map-empty"
          className="rounded-2xl border border-cream bg-white p-10 text-center text-sm text-muted"
        >
          <MapPin className="mx-auto mb-2 text-gray-400" size={28} />
          <p className="font-semibold text-gray-700">No valid GPS checkpoints recorded</p>
          <p className="mt-1 text-xs">
            This packet does not contain valid latitude/longitude coordinates yet. Missing locations are never fabricated.
          </p>
        </div>
      ) : (
        <>
          <div
            ref={mapElRef}
            data-testid="journey-map-canvas"
            style={{ width: '100%', height: 340, borderRadius: '1rem', overflow: 'hidden', border: '1px solid #dfd3c3' }}
            aria-label="Interactive OpenStreetMap of recorded supply-chain GPS checkpoints"
          />

          <div className="overflow-x-auto rounded-xl border border-cream bg-white">
            <table className="min-w-full divide-y divide-gray-200 text-xs">
              <thead className="bg-yellow-50">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold text-gray-700 uppercase">Stop</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-700 uppercase">Stage</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-700 uppercase">Coordinates</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-700 uppercase">Straight-line Δ</th>
                  <th className="px-3 py-2 text-right font-semibold text-gray-700 uppercase">Map</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {waypoints.map((wp) => (
                  <tr key={wp.stageKey}>
                    <td className="px-3 py-2 font-semibold text-cream-foreground">#{wp.stepNumber}</td>
                    <td className="px-3 py-2">
                      <span className="font-medium text-cream-foreground">{wp.label}</span>
                      {wp.actor && <span className="block text-muted">{wp.actor}</span>}
                    </td>
                    <td className="px-3 py-2 font-mono text-gray-700">{wp.formatted}</td>
                    <td className="px-3 py-2 text-gray-700">
                      {wp.distanceFromPrevKm != null ? `${wp.distanceFromPrevKm.toFixed(1)} km` : 'Origin'}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {wp.externalUrl && (
                        <a
                          href={wp.externalUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-leaf hover:underline inline-flex items-center gap-1"
                        >
                          Open <ExternalLink size={11} />
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted">
            Map tiles &copy;{' '}
            <a
              href="https://www.openstreetmap.org/copyright"
              target="_blank"
              rel="noreferrer"
              className="underline hover:text-leaf"
            >
              OpenStreetMap contributors
            </a>
            .
          </p>
        </>
      )}
    </section>
  );
};

export default JourneyMap;
