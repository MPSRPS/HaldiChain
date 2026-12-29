/**
 * Strict GPS coordinate parsing, validation, waypoint extraction, and
 * great-circle (straight-line) distance calculation for HaldiChain tracking.
 * NEVER fabricates missing coordinates, stages, or intermediate route points.
 */

const GPS_COORDS_REGEX = /^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/;

export function parseGpsCoords(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !GPS_COORDS_REGEX.test(trimmed)) return null;
  const [latStr, lngStr] = trimmed.split(',');
  const lat = Number(latStr);
  const lng = Number(lngStr);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return null;
  }
  return { lat, lng, formatted: `${lat.toFixed(6)}, ${lng.toFixed(6)}` };
}

export function buildExternalMapUrl(raw) {
  const parsed = parseGpsCoords(raw);
  if (!parsed) return null;
  return `https://www.google.com/maps?q=${encodeURIComponent(`${parsed.lat},${parsed.lng}`)}`;
}

/**
 * Haversine great-circle distance in kilometers (straight-line, NOT road distance).
 */
export function haversineKm(a, b) {
  if (!a || !b) return null;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const WAYPOINT_SPECS = [
  {
    key: 'harvest',
    label: 'Harvest (Farm)',
    gpsField: 'gps_coordinates',
    actorField: 'farmer_id',
    dateField: 'harvest_date',
  },
  {
    key: 'processing',
    label: 'Processing Unit',
    gpsField: 'processing_gps',
    actorField: 'grinding_facility_name',
    dateField: 'packaging_date',
  },
  {
    key: 'distributor',
    label: 'Distributor',
    gpsField: 'gps_coordinates',
    actorField: 'distributor_id',
    dateField: 'dispatch_date',
  },
  {
    key: 'supplier',
    label: 'Wholesale Supplier',
    gpsField: 'gps_coordinates',
    actorField: 'supplier_id',
    dateField: 'receipt_date',
  },
  {
    key: 'shopkeeper',
    label: 'Retail Shopkeeper',
    gpsField: 'gps_coordinates',
    actorField: 'shopkeeper_id',
    dateField: 'date_received',
  },
];

/**
 * Extract ONLY real, valid, recorded GPS checkpoints in supply-chain order.
 * Skips any stage that is missing or contains malformed/out-of-range coordinates.
 */
export function extractJourneyWaypoints(journeyData) {
  if (!journeyData || typeof journeyData !== 'object') return [];
  const waypoints = [];

  for (const spec of WAYPOINT_SPECS) {
    const stageObj = journeyData[spec.key];
    if (!stageObj || typeof stageObj !== 'object') continue;
    const coords = parseGpsCoords(stageObj[spec.gpsField]);
    if (!coords) continue;

    const prev = waypoints.length > 0 ? waypoints[waypoints.length - 1] : null;
    waypoints.push({
      stageKey: spec.key,
      stepNumber: waypoints.length + 1,
      label: spec.label,
      lat: coords.lat,
      lng: coords.lng,
      formatted: coords.formatted,
      actor: stageObj[spec.actorField] || null,
      date: stageObj[spec.dateField] || null,
      distanceFromPrevKm: prev ? haversineKm(prev, coords) : null,
      externalUrl: buildExternalMapUrl(coords.formatted),
    });
  }

  return waypoints;
}
