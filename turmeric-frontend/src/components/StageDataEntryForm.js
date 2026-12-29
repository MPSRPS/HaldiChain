import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStageAuth } from '../context/StageAuthContext';
import { useLanguage } from '../context/LanguageContext';
import { API } from '../config/api';
import { createOperationKeyManager, isUnknownTxError } from '../utils/idempotency';
import { Save, ArrowLeft, MapPin, RefreshCw, QrCode, AlertCircle } from 'lucide-react';
import PacketQRModal from './PacketQRModal';
import TransactionFeedback from './TransactionFeedback';

// ── Defined OUTSIDE component so they are never recreated on re-render ─────────
const inputClass = "haldi-input";
const selectClass = inputClass;

const MAX_ATOMIC_HANDOVER = 100;
const MAX_MINT_PER_TX = 500;
const SAFE_ID_REGEX = /^[a-zA-Z0-9._-]+$/;
const PERCENT_2DP_REGEX = /^\d+(?:\.\d{1,2})?$/;

const isValidPercent = (raw) => {
  const s = String(raw ?? '').trim();
  if (!PERCENT_2DP_REGEX.test(s)) return false;
  const num = Number(s);
  return Number.isFinite(num) && num >= 0 && num <= 100;
};

const isPositiveInteger = (raw) => {
  const s = String(raw ?? '').trim();
  if (!/^\d+$/.test(s)) return false;
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= 1;
};

const STAGE_HEADER_STYLES = {
  farmer: 'bg-gradient-leaf',
  processing: 'bg-gradient-saffron',
  distributor: 'bg-gradient-leaf',
  supplier: 'bg-gradient-saffron',
  shopkeeper: 'bg-gradient-leaf',
};

const GPS_COORDS_REGEX = /^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/;

const isValidGpsCoords = (value) => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!GPS_COORDS_REGEX.test(trimmed)) return false;
  const [latStr, lngStr] = trimmed.split(',');
  const lat = Number(latStr);
  const lng = Number(lngStr);
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
};

const getGeolocationErrorMessage = (err) => {
  switch (err?.code) {
    case 1: // PERMISSION_DENIED
      return 'Location permission was denied. Please allow location access in your browser settings and retry.';
    case 2: // POSITION_UNAVAILABLE
      return 'Unable to determine your location. Ensure device/OS location services are turned on and try again.';
    case 3: // TIMEOUT
      return 'Location request timed out (both high-accuracy and network lookups). Check that OS Location Services are enabled for your browser (Windows: Settings → Privacy & security → Location → Let desktop apps access your location), disable any VPN/privacy blocker temporarily, and retry.';
    default:
      return err?.message || 'Unable to fetch location. Please try again.';
  }
};

const GOOD_ACCURACY_METERS = 100;
const HIGH_ACC_WAIT_MS = 12000;
const LOW_ACC_WAIT_MS = 20000;

const watchBestPosition = (options, maxWaitMs, acceptAccuracyMeters, onWatchId) =>
  new Promise((resolve, reject) => {
    let bestPos = null;
    let settled = false;
    let watchId = null;

    const cleanup = () => {
      if (timerId != null) clearTimeout(timerId);
      if (watchId != null) {
        navigator.geolocation.clearWatch(watchId);
        onWatchId?.(null);
      }
    };

    const finishSuccess = (pos) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(pos);
    };

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (bestPos) {
        resolve(bestPos);
      } else {
        reject(err);
      }
    };

    const timerId = setTimeout(() => {
      if (bestPos) {
        finishSuccess(bestPos);
      } else {
        finishError({ code: 3, message: 'Location request timed out.' });
      }
    }, maxWaitMs);

    try {
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          if (!bestPos || (pos.coords.accuracy ?? Infinity) < (bestPos.coords.accuracy ?? Infinity)) {
            bestPos = pos;
          }
          if (acceptAccuracyMeters == null || (pos.coords.accuracy ?? Infinity) <= acceptAccuracyMeters) {
            finishSuccess(pos);
          }
        },
        (err) => {
          // If permission is denied, abort immediately; otherwise wait until timer if we already got a coarse fix
          if (err?.code === 1 || !bestPos) {
            finishError(err);
          }
        },
        options
      );
      onWatchId?.(watchId);
    } catch (syncErr) {
      finishError(syncErr);
    }
  });

const FormField = ({ label, required, children }) => (
  <div>
    <label className="block text-sm font-medium text-gray-700 mb-1">
      {label}{required && <span className="text-red-500 ml-1">*</span>}
    </label>
    {children}
  </div>
);

const GpsInput = ({ name, value, onFetch, fetching, statusText, error, accuracy, isFallback }) => (
  <div className="space-y-1.5">
    <div className="flex gap-2 items-center">
      <input
        name={name}
        value={value || ''}
        placeholder="Click GPS to capture current location"
        className={`${inputClass} bg-gray-50 cursor-not-allowed ${error ? 'border-red-400' : ''}`}
        readOnly
        aria-readonly="true"
        aria-invalid={Boolean(error)}
      />
      <button type="button" onClick={onFetch} disabled={fetching}
        className="shrink-0 inline-flex items-center gap-1 px-3 py-2 rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">
        {fetching ? <RefreshCw className="animate-spin" size={16} /> : <MapPin size={16} />}
        <span className="hidden md:inline">{fetching ? 'Locating...' : 'GPS'}</span>
      </button>
    </div>
    {fetching && statusText && (
      <p className="text-xs text-blue-600">{statusText}</p>
    )}
    {error && (
      <p className="text-xs text-red-600 flex items-start gap-1.5" role="alert">
        <AlertCircle size={14} className="shrink-0 mt-0.5" />
        <span>{error}</span>
      </p>
    )}
    {!fetching && !error && value && accuracy != null && (
      <p className="text-xs text-gray-500">
        Captured via {isFallback ? 'network/coarse location' : 'high-accuracy location'} (accuracy: ±{Math.round(accuracy)} m)
      </p>
    )}
  </div>
);
// ─────────────────────────────────────────────────────────────────────────────

const StageDataEntryForm = ({ onBack }) => {
  const { stageUser } = useStageAuth();
  const { t } = useLanguage();
  const [loading, setLoading] = useState(false);
  const [txFeedback, setTxFeedback] = useState(null); // { txState, message, txHash, blockNumber, dbSynced, dbWarning, idempotencyKeyPreserved }
  const [createdPacketIds, setCreatedPacketIds] = useState([]);
  const [showQRModal, setShowQRModal] = useState(false);
  const opKeysRef = useRef(createOperationKeyManager());
  const submitLockRef = useRef(false);

  const setError = (msg) => {
    if (!msg) {
      setTxFeedback(null);
      return;
    }
    setTxFeedback({ txState: null, message: msg });
  };

  const actorId = useMemo(
    () => stageUser?.username || stageUser?.id || '',
    [stageUser?.username, stageUser?.id]
  );
  const actorIdFieldName = useMemo(() => {
    switch (stageUser?.stage) {
      case 'farmer': return 'farmer_id';
      case 'distributor': return 'distributor_id';
      case 'supplier': return 'supplier_id';
      case 'shopkeeper': return 'shopkeeper_id';
      default: return null;
    }
  }, [stageUser?.stage]);

  const [farmers, setFarmers] = useState([]);
  const [selectedFarmer, setSelectedFarmer] = useState('');
  const [batches, setBatches] = useState([]);
  const [selectedBatch, setSelectedBatch] = useState('');
  const [loadingFarmers, setLoadingFarmers] = useState(false);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const [batchInfo, setBatchInfo] = useState(null);
  const [packetSizeGm, setPacketSizeGm] = useState('');
  const [createPacketCount, setCreatePacketCount] = useState('');
  const [loadingBatchInfo, setLoadingBatchInfo] = useState(false);
  const [packetsAtStage, setPacketsAtStage] = useState({ count: 0, packetIds: [] });
  const [receiveCount, setReceiveCount] = useState('');
  const [loadingPacketsByStage, setLoadingPacketsByStage] = useState(false);
  const [geoStatus, setGeoStatus] = useState({ fetching: false, statusText: '', error: '', accuracy: null, isFallback: false });
  const geoReqIdRef = useRef(0);
  const activeWatchRef = useRef(null);

  const cancelActiveWatch = () => {
    if (activeWatchRef.current != null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(activeWatchRef.current);
      activeWatchRef.current = null;
    }
  };

  // Single formData for processing + farmer fields
  const [formData, setFormData] = useState({});
  // Single receiveFormData for distributor/supplier/shopkeeper fields
  const [receiveFormData, setReceiveFormData] = useState({});

  const stageHeaderStyle = STAGE_HEADER_STYLES[stageUser?.stage] || 'bg-gradient-leaf';

  const stageTitle = {
    farmer: t('farmerFormTitle'),
    processing: 'Processing Data Entry',
    distributor: 'Distributor Data Entry',
    supplier: 'Supplier Data Entry',
    shopkeeper: 'Shopkeeper Data Entry',
  }[stageUser?.stage] || '';

  const stageDesc = {
    farmer: t('farmerFormDesc'),
    processing: 'Record processing and packaging information',
    distributor: 'Receive packets from processing and record distribution details',
    supplier: 'Receive packets from distributor and record supply details',
    shopkeeper: 'Receive packets from supplier and record receipt details',
  }[stageUser?.stage] || '';

  const previousStage = useMemo(() => {
    if (stageUser?.stage === 'distributor') return 'processing';
    if (stageUser?.stage === 'supplier') return 'distributor';
    if (stageUser?.stage === 'shopkeeper') return 'supplier';
    return null;
  }, [stageUser?.stage]);

  // ── Reset on stage change ──────────────────────────────────────────────────
  useEffect(() => {
    geoReqIdRef.current += 1;
    cancelActiveWatch();
    setFormData(actorIdFieldName && actorId ? { [actorIdFieldName]: actorId } : {});
    setReceiveFormData(actorIdFieldName && actorId ? { [actorIdFieldName]: actorId } : {});
    setGeoStatus({ fetching: false, statusText: '', error: '', accuracy: null, isFallback: false });
    setSelectedFarmer('');
    setSelectedBatch('');
    setTxFeedback(null);
    opKeysRef.current.resetAll();
  }, [stageUser?.stage]); // eslint-disable-line

  // ── Fetch farmers ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (['processing', 'distributor', 'supplier', 'shopkeeper'].includes(stageUser?.stage)) {
      setLoadingFarmers(true);
      API.getFarmers()
        .then(r => setFarmers(r.data.farmers || []))
        .catch(e => setError(`Failed to load farmers: ${e.message}`))
        .finally(() => setLoadingFarmers(false));
    }
  }, [stageUser?.stage]);

  // ── Fetch batches when farmer selected ────────────────────────────────────
  useEffect(() => {
    if (selectedFarmer) {
      setLoadingBatches(true);
      API.getBatchesForFarmer(selectedFarmer)
        .then(r => { setBatches(r.data.batches || []); setSelectedBatch(''); })
        .catch(e => { setError(`Failed to load batches: ${e.message}`); setBatches([]); })
        .finally(() => setLoadingBatches(false));
    } else {
      setBatches([]);
      setSelectedBatch('');
    }
  }, [selectedFarmer]);

  // ── Fetch batch info (available gm / max packets) ─────────────────────────
  useEffect(() => {
    if (stageUser?.stage === 'processing' && selectedBatch) {
      setLoadingBatchInfo(true);
      const size = packetSizeGm ? Number(packetSizeGm) : null;
      (size && size > 0 ? API.getBatchInfo(selectedBatch, size) : API.getBatchInfo(selectedBatch))
        .then(r => setBatchInfo(r.data || null))
        .catch(() => setBatchInfo(null))
        .finally(() => setLoadingBatchInfo(false));
    } else {
      setBatchInfo(null);
    }
  }, [selectedBatch, packetSizeGm, stageUser?.stage]);

  // ── Fetch packets at previous stage ───────────────────────────────────────
  useEffect(() => {
    if (previousStage && selectedBatch) {
      setLoadingPacketsByStage(true);
      API.getPacketsByStage(selectedBatch, previousStage)
        .then(r => setPacketsAtStage({ count: r.data.count || 0, packetIds: r.data.packetIds || [] }))
        .catch(() => setPacketsAtStage({ count: 0, packetIds: [] }))
        .finally(() => setLoadingPacketsByStage(false));
    } else {
      setPacketsAtStage({ count: 0, packetIds: [] });
    }
  }, [previousStage, selectedBatch]);

  // ── GPS helper ─────────────────────────────────────────────────────────────
  const formatCoords = (coords) => `${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}`;

  const fetchLocation = async (target = 'form', fieldName = 'gps_coordinates') => {
    if (!window.isSecureContext) {
      setGeoStatus({
        fetching: false,
        statusText: '',
        error: `Browser geolocation requires HTTPS or http://localhost (current origin: ${window.location.origin}). Open this app via HTTPS or localhost to capture verified GPS coordinates.`,
        accuracy: null,
        isFallback: false,
      });
      return;
    }
    if (!('geolocation' in navigator)) {
      setGeoStatus({
        fetching: false,
        statusText: '',
        error: 'Geolocation is not supported by this browser.',
        accuracy: null,
        isFallback: false,
      });
      return;
    }

    cancelActiveWatch();
    const reqId = ++geoReqIdRef.current;
    setGeoStatus({ fetching: true, statusText: 'Acquiring high-accuracy location...', error: '', accuracy: null, isFallback: false });

    try {
      let position;
      let isFallback = false;
      try {
        position = await watchBestPosition(
          { enableHighAccuracy: true, timeout: HIGH_ACC_WAIT_MS, maximumAge: 15000 },
          HIGH_ACC_WAIT_MS,
          GOOD_ACCURACY_METERS,
          (id) => { if (geoReqIdRef.current === reqId) activeWatchRef.current = id; }
        );
      } catch (highAccErr) {
        if (geoReqIdRef.current !== reqId) return;
        // Only fall back when the device cannot provide a high-accuracy fix or times out
        if (highAccErr?.code === 2 || highAccErr?.code === 3) {
          setGeoStatus({
            fetching: true,
            statusText: 'High-accuracy timed out. Trying network location...',
            error: '',
            accuracy: null,
            isFallback: false,
          });
          position = await watchBestPosition(
            { enableHighAccuracy: false, timeout: LOW_ACC_WAIT_MS, maximumAge: 60000 },
            LOW_ACC_WAIT_MS,
            null,
            (id) => { if (geoReqIdRef.current === reqId) activeWatchRef.current = id; }
          );
          isFallback = true;
        } else {
          throw highAccErr;
        }
      }

      if (geoReqIdRef.current !== reqId) return;
      activeWatchRef.current = null;

      const value = formatCoords(position.coords);
      if (target === 'receive') {
        setReceiveFormData(prev => ({ ...prev, gps_coordinates: value }));
      } else {
        setFormData(prev => ({ ...prev, [fieldName]: value }));
      }
      setGeoStatus({
        fetching: false,
        statusText: '',
        error: '',
        accuracy: position.coords.accuracy ?? null,
        isFallback,
      });
    } catch (err) {
      if (geoReqIdRef.current !== reqId) return;
      activeWatchRef.current = null;
      setGeoStatus({
        fetching: false,
        statusText: '',
        error: getGeolocationErrorMessage(err),
        accuracy: null,
        isFallback: false,
      });
    }
  };

  // Auto-fetch GPS on stage load
  useEffect(() => {
    if (stageUser?.stage === 'farmer') fetchLocation('form', 'gps_coordinates');
    if (stageUser?.stage === 'processing') fetchLocation('form', 'processing_gps');
    if (['distributor', 'supplier', 'shopkeeper'].includes(stageUser?.stage)) fetchLocation('receive');
    return () => {
      geoReqIdRef.current += 1;
      cancelActiveWatch();
    };
  }, [stageUser?.stage]); // eslint-disable-line

  // ── Stable onChange handlers (defined once, not inline) ───────────────────
  const handleFormChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const handleReceiveChange = (e) => {
    const { name, value } = e.target;
    setReceiveFormData(prev => ({ ...prev, [name]: value }));
  };

  // ── Submit: create packets (processing) ───────────────────────────────────
  const handleCreatePacketsSubmit = async (e) => {
    e.preventDefault();
    if (submitLockRef.current) return;
    if (!isValidGpsCoords(formData.processing_gps)) {
      setError(geoStatus.error || 'Valid GPS coordinates are required. Please click GPS to capture your current location.');
      return;
    }
    if (!isValidPercent(formData.moisture_content)) {
      setError('Moisture content must be between 0.00 and 100.00 with at most 2 decimal places.');
      return;
    }
    if (!isValidPercent(formData.curcumin_content)) {
      setError('Curcumin content must be between 0.00 and 100.00 with at most 2 decimal places.');
      return;
    }
    const maxAllowed = Math.min(batchInfo?.maxPackets ?? 0, MAX_MINT_PER_TX);
    if (!isPositiveInteger(createPacketCount)) {
      setError(`Enter a whole number of packets between 1 and ${maxAllowed}.`);
      return;
    }
    const count = parseInt(createPacketCount, 10);
    if (!selectedBatch || !packetSizeGm || count < 1 || count > maxAllowed) {
      setError(
        count > MAX_MINT_PER_TX
          ? `Maximum ${MAX_MINT_PER_TX} packets can be minted per transaction.`
          : `Enter number of packets between 1 and ${maxAllowed}.`
      );
      return;
    }
    if (!SAFE_ID_REGEX.test(String(formData.distributor_id || '').trim())) {
      setError('Distributor ID may only contain letters, numbers, ".", "_", and "-".');
      return;
    }

    const payload = {
      packet_size_gm: Number(packetSizeGm),
      count,
      processing_gps: formData.processing_gps || '',
      grinding_facility_name: String(formData.grinding_facility_name || '').trim(),
      moisture_content: String(formData.moisture_content).trim(),
      curcumin_content: String(formData.curcumin_content).trim(),
      heavy_metals: formData.heavy_metals || '',
      physical_properties: String(formData.physical_properties || '').trim(),
      packaging_date: formData.packaging_date || '',
      packaging_unit: `${packetSizeGm}g`,
      expiry_date: formData.expiry_date || '',
      sending_box_code: String(formData.sending_box_code || '').trim(),
      distributor_id: String(formData.distributor_id || '').trim(),
    };
    const opName = `create-packets:${selectedBatch}`;
    const idempotencyKey = opKeysRef.current.getKey(opName, payload);
    submitLockRef.current = true;
    setLoading(true);
    setTxFeedback({ txState: 'SUBMITTED', message: `Submitting ${count} packet(s) for batch ${selectedBatch}...` });
    try {
      const res = await API.createPackets(selectedBatch, payload, { idempotencyKey });
      opKeysRef.current.markResolved(opName);
      const createdIds = res.data.packetIds || [];
      setCreatedPacketIds(createdIds);
      setTxFeedback({
        txState: 'CONFIRMED',
        message: res.data.message || `Created ${count} packet(s).`,
        txHash: res.data.txHash || null,
        blockNumber: res.data.blockNumber ?? null,
        dbSynced: res.data.dbSynced !== false,
        dbWarning: res.data.warning || '',
      });
      setCreatePacketCount('');
      setPacketSizeGm('');
      const infoRes = await API.getBatchInfo(selectedBatch);
      setBatchInfo(infoRes.data);
    } catch (err) {
      if (isUnknownTxError(err)) {
        opKeysRef.current.markUnknown(opName);
        setTxFeedback({
          txState: 'UNKNOWN',
          message: err?.message || 'Transaction outcome is unknown.',
          txHash: err.txHash || null,
          idempotencyKeyPreserved: true,
        });
      } else {
        if (err.txState === 'NOT_SUBMITTED' || [400, 403, 404, 409].includes(err.status)) {
          opKeysRef.current.markResolved(opName);
        }
        setTxFeedback({
          txState: err.txState === 'REVERTED' ? 'REVERTED' : null,
          message: err?.message || 'Failed to create packets.',
          txHash: err.txHash || null,
          blockNumber: err.blockNumber ?? null,
        });
      }
    } finally {
      submitLockRef.current = false;
      setLoading(false);
    }
  };

  // ── Submit: receive packets (distributor/supplier/shopkeeper) ─────────────
  const handleReceiveSubmit = async (e) => {
    e.preventDefault();
    if (submitLockRef.current) return;
    if (!isValidGpsCoords(receiveFormData.gps_coordinates)) {
      setError(geoStatus.error || 'Valid GPS coordinates are required. Please click GPS to capture your current location.');
      return;
    }
    if (!isPositiveInteger(receiveCount)) {
      setError(`Enter a whole number of packets between 1 and ${Math.min(packetsAtStage.count || 0, MAX_ATOMIC_HANDOVER)}.`);
      return;
    }
    const count = parseInt(receiveCount, 10);
    if (count > MAX_ATOMIC_HANDOVER) {
      setError(
        `Atomic batch handovers are limited to ${MAX_ATOMIC_HANDOVER} packets per transaction. ` +
        `HaldiChain does not silently split atomic handovers — submit a batch of 1–${MAX_ATOMIC_HANDOVER}.`
      );
      return;
    }
    if (!selectedBatch || !selectedFarmer || count < 1 || count > (packetsAtStage.count || 0)) {
      setError(`Enter number of packets between 1 and ${Math.min(packetsAtStage.count || 0, MAX_ATOMIC_HANDOVER)}.`);
      return;
    }

    const stage = stageUser?.stage;
    const base = { batch_id: selectedBatch, farmer_id: selectedFarmer, count, ...receiveFormData };
    if (actorIdFieldName && actorId) base[actorIdFieldName] = base[actorIdFieldName] ?? actorId;
    const opName = `${stage}-receive:${selectedBatch}`;
    const idempotencyKey = opKeysRef.current.getKey(opName, base);
    submitLockRef.current = true;
    setLoading(true);
    setTxFeedback({ txState: 'SUBMITTED', message: `Submitting atomic receipt of ${count} packet(s)...` });
    try {
      let res;
      if (stage === 'distributor') res = await API.distributorReceive(base, { idempotencyKey });
      else if (stage === 'supplier') res = await API.supplierReceive(base, { idempotencyKey });
      else if (stage === 'shopkeeper') res = await API.shopkeeperReceive(base, { idempotencyKey });
      else throw new Error('Invalid stage');
      opKeysRef.current.markResolved(opName);
      setTxFeedback({
        txState: 'CONFIRMED',
        message: res.data.message || `Received ${count} packet(s).`,
        txHash: res.data.txHash || null,
        blockNumber: res.data.blockNumber ?? null,
        dbSynced: res.data.dbSynced !== false,
        dbWarning: res.data.warning || '',
      });
      setReceiveCount('');
      setPacketsAtStage((p) => ({ count: Math.max(0, (p.count || 0) - count), packetIds: [] }));
    } catch (err) {
      if (isUnknownTxError(err)) {
        opKeysRef.current.markUnknown(opName);
        setTxFeedback({
          txState: 'UNKNOWN',
          message: err?.message || 'Transaction outcome is unknown.',
          txHash: err.txHash || null,
          idempotencyKeyPreserved: true,
        });
      } else {
        if (err.txState === 'NOT_SUBMITTED' || [400, 403, 404, 409].includes(err.status)) {
          opKeysRef.current.markResolved(opName);
        }
        setTxFeedback({
          txState: err.txState === 'REVERTED' ? 'REVERTED' : null,
          message: err?.message || 'Failed to receive packets.',
          txHash: err.txHash || null,
          blockNumber: err.blockNumber ?? null,
        });
      }
    } finally {
      submitLockRef.current = false;
      setLoading(false);
    }
  };

  // ── Submit: farmer harvest ─────────────────────────────────────────────────
  const handleFarmerSubmit = async (e) => {
    e.preventDefault();
    if (submitLockRef.current) return;
    if (!SAFE_ID_REGEX.test(String(formData.batch_id || '').trim())) {
      setError('Batch ID may only contain letters, numbers, ".", "_", and "-".');
      return;
    }
    if (!isPositiveInteger(formData.quantity_gm)) {
      setError('Quantity (grams) must be a positive whole number greater than 0.');
      return;
    }
    if (!String(formData.fertilizer || '').trim()) {
      setError('Fertilizer used is required.');
      return;
    }
    if (!isValidGpsCoords(formData.gps_coordinates)) {
      setError(geoStatus.error || 'Valid GPS coordinates are required. Please click GPS to capture your current location.');
      return;
    }

    const payload = {
      ...formData,
      batch_id: String(formData.batch_id).trim(),
      product_name: String(formData.product_name || '').trim(),
      fertilizer: String(formData.fertilizer).trim(),
      quantity_gm: Number(formData.quantity_gm),
    };
    const opName = 'harvest';
    const idempotencyKey = opKeysRef.current.getKey(opName, payload);
    submitLockRef.current = true;
    setLoading(true);
    setTxFeedback({ txState: 'SUBMITTED', message: `Submitting harvest batch ${payload.batch_id}...` });
    try {
      const res = await API.addHarvest(payload, { idempotencyKey });
      opKeysRef.current.markResolved(opName);
      setTxFeedback({
        txState: 'CONFIRMED',
        message: 'Harvest recorded on-chain successfully.',
        txHash: res.data.txHash || null,
        blockNumber: res.data.blockNumber ?? null,
        dbSynced: res.data.dbSynced !== false,
        dbWarning: res.data.warning || '',
      });
      // Keep captured GPS intact for visibility; reset only batch fields
      setFormData({
        ...(actorIdFieldName && actorId ? { [actorIdFieldName]: actorId } : {}),
        gps_coordinates: formData.gps_coordinates,
      });
    } catch (err) {
      if (isUnknownTxError(err)) {
        opKeysRef.current.markUnknown(opName);
        setTxFeedback({
          txState: 'UNKNOWN',
          message: err?.message || 'Transaction outcome is unknown.',
          txHash: err.txHash || null,
          idempotencyKeyPreserved: true,
        });
      } else {
        if (err.txState === 'NOT_SUBMITTED' || [400, 403, 404, 409].includes(err.status)) {
          opKeysRef.current.markResolved(opName);
        }
        setTxFeedback({
          txState: err.txState === 'REVERTED' ? 'REVERTED' : null,
          message: err?.message || 'Failed to submit data',
          txHash: err.txHash || null,
          blockNumber: err.blockNumber ?? null,
        });
      }
    } finally {
      submitLockRef.current = false;
      setLoading(false);
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <>
    <div className="max-w-4xl mx-auto p-4 sm:p-6">
      <div className="haldi-card p-6 sm:p-8">

        {/* Header */}
        <div className="mb-6">
          {onBack && (
            <button type="button" onClick={onBack} className="inline-flex items-center gap-2 text-sm text-muted hover:text-leaf mb-4">
              <ArrowLeft size={18} /> Back to Dashboard
            </button>
          )}
          <div className={`${stageHeaderStyle} p-5 rounded-2xl shadow-soft`}>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white mb-1">{stageTitle}</h1>
            <p className="text-sm text-green-50">{stageDesc}</p>
          </div>
        </div>

        {/* Unified Transaction Feedback */}
        {txFeedback && (
          <div className="mb-6">
            <TransactionFeedback
              txState={txFeedback.txState}
              message={txFeedback.message}
              txHash={txFeedback.txHash}
              blockNumber={txFeedback.blockNumber}
              dbSynced={txFeedback.dbSynced}
              dbWarning={txFeedback.dbWarning}
              idempotencyKeyPreserved={txFeedback.idempotencyKeyPreserved}
              actions={
                txFeedback.txState === 'CONFIRMED' && createdPacketIds.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowQRModal(true)}
                    className="haldi-btn-saffron py-2 px-4 text-xs"
                  >
                    <QrCode size={15} /> View QR Codes ({createdPacketIds.length})
                  </button>
                ) : null
              }
            />
          </div>
        )}

        {/* ── FARMER ──────────────────────────────────────────────────────── */}
        {stageUser?.stage === 'farmer' && (
          <form onSubmit={handleFarmerSubmit} className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <FormField label={t('farmerId')} required>
                <input name="farmer_id" value={formData.farmer_id || ''} onChange={handleFormChange} className={`${inputClass} bg-gray-50`} readOnly />
              </FormField>
              <FormField label={t('productName')} required>
                <input name="product_name" value={formData.product_name || ''} onChange={handleFormChange} className={inputClass} required placeholder={t('productNamePlaceholder')} />
              </FormField>
              <FormField label={t('batchId')} required>
                <input name="batch_id" value={formData.batch_id || ''} onChange={handleFormChange} className={inputClass} required placeholder="e.g. B001" />
              </FormField>
              <FormField label={t('quantityGm')} required>
                <input name="quantity_gm" type="number" min={1} step={1} value={formData.quantity_gm || ''} onChange={handleFormChange} className={inputClass} required placeholder="e.g. 750" />
              </FormField>
              <FormField label={t('harvestDate')} required>
                <input name="harvest_date" type="date" value={formData.harvest_date || ''} onChange={handleFormChange} className={inputClass} required />
              </FormField>
              <FormField label={t('fertilizerUsed')} required>
                <input name="fertilizer" value={formData.fertilizer || ''} onChange={handleFormChange} className={inputClass} required placeholder={t('fertilizerPlaceholder')} />
              </FormField>
              <FormField label={t('organicStatus')} required>
                <select name="organic_status" value={formData.organic_status || ''} onChange={handleFormChange} className={selectClass} required>
                  <option value="">{t('selectStatus')}</option>
                  <option value="Organic">{t('organicOption')}</option>
                  <option value="Non-Organic">{t('nonOrganicOption')}</option>
                </select>
              </FormField>
              <div className="md:col-span-2">
                <FormField label={t('gpsCoordinates')} required>
                  <GpsInput
                    name="gps_coordinates"
                    value={formData.gps_coordinates}
                    onFetch={() => fetchLocation('form', 'gps_coordinates')}
                    fetching={geoStatus.fetching}
                    statusText={geoStatus.statusText}
                    error={geoStatus.error}
                    accuracy={geoStatus.accuracy}
                    isFallback={geoStatus.isFallback}
                  />
                </FormField>
                <p className="mt-1.5 text-xs text-muted">{t('farmerReadOnlyNote')}</p>
              </div>
            </div>
            <div className="flex justify-end">
              <button type="submit" disabled={loading}
                className="bg-green-600 text-white px-8 py-3 rounded-lg font-medium hover:bg-green-700 disabled:opacity-50 flex items-center gap-2">
                {loading ? <><div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white" />{t('submitting')}</> : <><Save size={20} />{t('submitHarvest')}</>}
              </button>
            </div>
          </form>
        )}

        {/* ── PROCESSING ──────────────────────────────────────────────────── */}
        {stageUser?.stage === 'processing' && (
          <form onSubmit={handleCreatePacketsSubmit} className="space-y-6">

            {/* Batch Selection */}
            <div className="p-5 border-2 border-blue-200 rounded-xl bg-blue-50/40">
              <h2 className="text-lg font-bold text-gray-800 mb-4">Batch Selection</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <FormField label="Select Farmer" required>
                  <select value={selectedFarmer} onChange={e => setSelectedFarmer(e.target.value)} className={selectClass} required disabled={loadingFarmers}>
                    <option value="">{loadingFarmers ? 'Loading...' : 'Select Farmer'}</option>
                    {farmers.map(f => { const id = typeof f === 'string' ? f : String(f || ''); return <option key={id} value={id}>{id}</option>; })}
                  </select>
                </FormField>
                <FormField label="Select Batch ID" required>
                  <select value={selectedBatch} onChange={e => setSelectedBatch(e.target.value)} className={selectClass} required disabled={!selectedFarmer || loadingBatches}>
                    <option value="">{!selectedFarmer ? 'Select farmer first' : loadingBatches ? 'Loading...' : batches.length === 0 ? 'No batches' : 'Select Batch'}</option>
                    {batches.map(b => <option key={b.batchId} value={b.batchId}>{b.batchId} {b.availableGm != null ? `(${b.availableGm}gm avail)` : ''}</option>)}
                  </select>
                </FormField>
              </div>
              {selectedBatch && (
                <div className="mt-3 p-3 bg-white rounded-lg border border-blue-200 text-sm text-gray-700">
                  Available quantity (after 8% processing loss):{' '}
                  <strong>{loadingBatchInfo ? 'Loading...' : batchInfo?.availableGm != null ? `${batchInfo.availableGm} gm` : '—'}</strong>
                </div>
              )}
            </div>

            {selectedBatch && (
              <>
                {/* Lab & Quality Testing */}
                <div className="p-5 border border-gray-200 rounded-xl">
                  <h2 className="text-lg font-bold text-gray-800 mb-4">Lab & Quality Testing</h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="md:col-span-2">
                      <FormField label="Processing GPS" required>
                        <GpsInput
                          name="processing_gps"
                          value={formData.processing_gps}
                          onFetch={() => fetchLocation('form', 'processing_gps')}
                          fetching={geoStatus.fetching}
                          statusText={geoStatus.statusText}
                          error={geoStatus.error}
                          accuracy={geoStatus.accuracy}
                          isFallback={geoStatus.isFallback}
                        />
                      </FormField>
                    </div>
                    <FormField label="Grinding Facility Name" required>
                      <input name="grinding_facility_name" type="text" value={formData.grinding_facility_name || ''} onChange={handleFormChange} className={inputClass} required placeholder="e.g. Sri Ram Grinding Unit" />
                    </FormField>
                    <FormField label="Moisture Content (%)" required>
                      <input name="moisture_content" type="number" min="0" max="100" step="0.01" value={formData.moisture_content ?? ''} onChange={handleFormChange} className={inputClass} required placeholder="0.00 – 100.00 (e.g. 5.50)" />
                    </FormField>
                    <FormField label="Curcumin Content (%)" required>
                      <input name="curcumin_content" type="number" min="0" max="100" step="0.01" value={formData.curcumin_content ?? ''} onChange={handleFormChange} className={inputClass} required placeholder="0.00 – 100.00 (e.g. 3.25)" />
                    </FormField>
                    <FormField label="Heavy Metals Check" required>
                      <select name="heavy_metals" value={formData.heavy_metals || ''} onChange={handleFormChange} className={selectClass} required>
                        <option value="">Select result</option>
                        <option value="Pass">Pass</option>
                        <option value="Fail">Fail</option>
                      </select>
                    </FormField>
                    <FormField label="Physical Properties" required>
                      <input name="physical_properties" type="text" value={formData.physical_properties || ''} onChange={handleFormChange} className={inputClass} required placeholder="e.g. Fine yellow powder" />
                    </FormField>
                  </div>
                </div>

                {/* Packaging Info */}
                <div className="p-5 border border-gray-200 rounded-xl">
                  <h2 className="text-lg font-bold text-gray-800 mb-4">Packaging Information</h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <FormField label="Packaging Date" required>
                      <input name="packaging_date" type="date" value={formData.packaging_date || ''} onChange={handleFormChange} className={inputClass} required />
                    </FormField>
                    <FormField label="Expiry Date" required>
                      <input name="expiry_date" type="date" value={formData.expiry_date || ''} onChange={handleFormChange} className={inputClass} required />
                    </FormField>
                    <FormField label="Sending Box Code" required>
                      <input name="sending_box_code" type="text" value={formData.sending_box_code || ''} onChange={handleFormChange} className={inputClass} required placeholder="e.g. BOX-001" />
                    </FormField>
                    <FormField label="Distributor ID" required>
                      <input name="distributor_id" type="text" value={formData.distributor_id || ''} onChange={handleFormChange} className={inputClass} required placeholder="e.g. dist1" />
                    </FormField>
                  </div>
                </div>

                {/* Packet Creation */}
                <div className="p-5 border-2 border-blue-300 rounded-xl bg-blue-50/40">
                  <h2 className="text-lg font-bold text-gray-800 mb-4">Create Packets</h2>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
                    <FormField label="Packet size (gm)" required>
                      <select value={packetSizeGm} onChange={e => setPacketSizeGm(e.target.value)} className={selectClass} required>
                        <option value="">Select size</option>
                        {[50, 100, 250, 500].map(g => <option key={g} value={g}>{g} gm</option>)}
                      </select>
                    </FormField>
                    <div>
                      <p className="text-sm font-medium text-gray-700 mb-1">Max packets (for this size)</p>
                      <p className="py-2 text-gray-800 font-semibold">{loadingBatchInfo ? '...' : batchInfo?.maxPackets != null ? batchInfo.maxPackets : '—'}</p>
                    </div>
                    <FormField label="Number of packets to create" required>
                      <input type="number" min={1} max={Math.min(batchInfo?.maxPackets ?? 0, MAX_MINT_PER_TX)} step={1} value={createPacketCount}
                        onChange={e => setCreatePacketCount(e.target.value)} className={inputClass} required placeholder="e.g. 5" />
                    </FormField>
                  </div>
                  <p className="mt-2 text-xs text-gray-500">Enter percentages from 0.00 to 100.00 (up to 2 decimal places). Max {MAX_MINT_PER_TX} packets per submission.</p>
                </div>

                <div className="flex justify-end">
                  <button type="submit" disabled={loading || loadingBatchInfo || (batchInfo?.maxPackets ?? 0) < 1}
                    className="bg-blue-600 text-white px-8 py-3 rounded-lg font-medium hover:bg-blue-700 disabled:opacity-50 flex items-center gap-2">
                    {loading ? <><div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white" />Creating...</> : <><Save size={20} />Create Packets</>}
                  </button>
                </div>
              </>
            )}
          </form>
        )}

        {/* ── DISTRIBUTOR / SUPPLIER / SHOPKEEPER ─────────────────────────── */}
        {['distributor', 'supplier', 'shopkeeper'].includes(stageUser?.stage) && (
          <form onSubmit={handleReceiveSubmit} className="space-y-6">

            {/* Batch Selection */}
            <div className="p-5 border-2 border-purple-200 rounded-xl bg-purple-50/40">
              <h2 className="text-lg font-bold text-gray-800 mb-4">Select Batch</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <FormField label="Select Farmer" required>
                  <select value={selectedFarmer} onChange={e => setSelectedFarmer(e.target.value)} className={selectClass} required disabled={loadingFarmers}>
                    <option value="">{loadingFarmers ? 'Loading...' : 'Select Farmer'}</option>
                    {farmers.map(f => { const id = typeof f === 'string' ? f : String(f || ''); return <option key={id} value={id}>{id}</option>; })}
                  </select>
                </FormField>
                <FormField label="Select Batch ID" required>
                  <select value={selectedBatch} onChange={e => setSelectedBatch(e.target.value)} className={selectClass} required disabled={!selectedFarmer || loadingBatches}>
                    <option value="">{!selectedFarmer ? 'Select farmer first' : loadingBatches ? 'Loading...' : batches.length === 0 ? 'No batches' : 'Select Batch'}</option>
                    {batches.map(b => <option key={b.batchId} value={b.batchId}>{b.batchId}</option>)}
                  </select>
                </FormField>
              </div>
              {selectedBatch && (
                <div className="mt-3 p-3 bg-white rounded-lg border border-purple-200 text-sm text-gray-700">
                  Packets available at <strong>{previousStage}</strong>:{' '}
                  <strong>{loadingPacketsByStage ? 'Loading...' : packetsAtStage.count ?? 0}</strong>
                </div>
              )}
            </div>

            {selectedBatch && (
              <>
                {/* Stage-specific fields */}
                <div className="p-5 border border-gray-200 rounded-xl">
                  <h2 className="text-lg font-bold text-gray-800 mb-4">
                    {stageUser?.stage === 'distributor' && 'Distribution Details'}
                    {stageUser?.stage === 'supplier' && 'Supply Details'}
                    {stageUser?.stage === 'shopkeeper' && 'Receipt Details'}
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">

                    {stageUser?.stage === 'distributor' && (<>
                      <FormField label="Distributor ID" required>
                        <input name="distributor_id" value={receiveFormData.distributor_id ?? actorId} onChange={handleReceiveChange} className={`${inputClass} bg-gray-50`} readOnly />
                      </FormField>
                      <FormField label="GPS Coordinates" required>
                        <GpsInput
                          name="gps_coordinates"
                          value={receiveFormData.gps_coordinates}
                          onFetch={() => fetchLocation('receive')}
                          fetching={geoStatus.fetching}
                          statusText={geoStatus.statusText}
                          error={geoStatus.error}
                          accuracy={geoStatus.accuracy}
                          isFallback={geoStatus.isFallback}
                        />
                      </FormField>
                      <FormField label="Received Box Code" required>
                        <input name="received_box_code" value={receiveFormData.received_box_code || ''} onChange={handleReceiveChange} className={inputClass} required placeholder="e.g. BOX-001" />
                      </FormField>
                      <FormField label="Dispatch Date" required>
                        <input name="dispatch_date" type="date" value={receiveFormData.dispatch_date || ''} onChange={handleReceiveChange} className={inputClass} required />
                      </FormField>
                      <FormField label="Sending Box Code" required>
                        <input name="sending_box_code" value={receiveFormData.sending_box_code || ''} onChange={handleReceiveChange} className={inputClass} required placeholder="e.g. BOX-002" />
                      </FormField>
                      <FormField label="Supplier ID" required>
                        <input name="supplier_id" value={receiveFormData.supplier_id || ''} onChange={handleReceiveChange} className={inputClass} required placeholder="e.g. supplier1" />
                      </FormField>
                    </>)}

                    {stageUser?.stage === 'supplier' && (<>
                      <FormField label="Supplier ID" required>
                        <input name="supplier_id" value={receiveFormData.supplier_id ?? actorId} onChange={handleReceiveChange} className={`${inputClass} bg-gray-50`} readOnly />
                      </FormField>
                      <FormField label="Received Box Code" required>
                        <input name="received_box_code" value={receiveFormData.received_box_code || ''} onChange={handleReceiveChange} className={inputClass} required placeholder="e.g. BOX-001" />
                      </FormField>
                      <FormField label="GPS Coordinates" required>
                        <GpsInput
                          name="gps_coordinates"
                          value={receiveFormData.gps_coordinates}
                          onFetch={() => fetchLocation('receive')}
                          fetching={geoStatus.fetching}
                          statusText={geoStatus.statusText}
                          error={geoStatus.error}
                          accuracy={geoStatus.accuracy}
                          isFallback={geoStatus.isFallback}
                        />
                      </FormField>
                      <FormField label="Receipt Date" required>
                        <input name="receipt_date" type="date" value={receiveFormData.receipt_date || ''} onChange={handleReceiveChange} className={inputClass} required />
                      </FormField>
                      <FormField label="Shopkeeper ID" required>
                        <input name="shopkeeper_id" value={receiveFormData.shopkeeper_id || ''} onChange={handleReceiveChange} className={inputClass} required placeholder="e.g. shop1" />
                      </FormField>
                    </>)}

                    {stageUser?.stage === 'shopkeeper' && (<>
                      <FormField label="Shopkeeper ID" required>
                        <input name="shopkeeper_id" value={receiveFormData.shopkeeper_id ?? actorId} onChange={handleReceiveChange} className={`${inputClass} bg-gray-50`} readOnly />
                      </FormField>
                      <FormField label="GPS Coordinates" required>
                        <GpsInput
                          name="gps_coordinates"
                          value={receiveFormData.gps_coordinates}
                          onFetch={() => fetchLocation('receive')}
                          fetching={geoStatus.fetching}
                          statusText={geoStatus.statusText}
                          error={geoStatus.error}
                          accuracy={geoStatus.accuracy}
                          isFallback={geoStatus.isFallback}
                        />
                      </FormField>
                      <FormField label="Date Received" required>
                        <input name="date_received" type="date" value={receiveFormData.date_received || ''} onChange={handleReceiveChange} className={inputClass} required />
                      </FormField>
                    </>)}

                  </div>
                </div>

                {/* Packet count */}
                <div className="p-5 border-2 border-yellow-300 rounded-xl bg-yellow-50">
                  <h2 className="text-lg font-bold text-gray-800 mb-3">Receive Packets (Atomic Handover)</h2>
                  <FormField label="Number of packets to receive" required>
                    <input type="number" min={1} max={Math.min(packetsAtStage.count || 0, MAX_ATOMIC_HANDOVER)} step={1} value={receiveCount}
                      onChange={e => setReceiveCount(e.target.value)}
                      className="haldi-input max-w-xs"
                      required placeholder={`1–${Math.min(packetsAtStage.count || 0, MAX_ATOMIC_HANDOVER) || MAX_ATOMIC_HANDOVER}`} />
                  </FormField>
                  <p className="text-xs text-gray-600 mt-2">
                    You can receive up to <strong>{MAX_ATOMIC_HANDOVER} packets</strong> at a time.
                  </p>
                </div>

                <div className="flex justify-end">
                  <button type="submit" disabled={loading || loadingPacketsByStage || (packetsAtStage.count || 0) < 1}
                    className="haldi-btn-primary py-3 px-8">
                    {loading ? <><RefreshCw size={18} className="animate-spin" />Submitting...</> : <><Save size={18} />Receive Packets</>}
                  </button>
                </div>
              </>
            )}
          </form>
        )}

      </div>
    </div>

    {showQRModal && (
      <PacketQRModal
        packetIds={createdPacketIds}
        baseUrl={window.location.origin}
        onClose={() => setShowQRModal(false)}
      />
    )}
    </>
  );
};

export default StageDataEntryForm;