const { z } = require('zod');
const { ethers } = require('ethers');

const STAGES = ['farmer', 'processing', 'distributor', 'supplier', 'shopkeeper'];
const GPS_COORDS_REGEX = /^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/;
const PERCENT_REGEX = /^\d+(?:\.\d{1,2})?$/;

const safeText = (label, max = 200) =>
  z.string({ required_error: `${label} is required.` })
    .trim()
    .min(1, `${label} is required.`)
    .max(max, `${label} must be at most ${max} characters.`);

const safeId = (label, max = 100) =>
  z.string({ required_error: `${label} is required.` })
    .trim()
    .min(1, `${label} is required.`)
    .max(max, `${label} must be at most ${max} characters.`)
    .regex(/^[a-zA-Z0-9._-]+$/, `${label} may only contain letters, numbers, '.', '_', and '-'.`);

const optionalActorId = (label) =>
  z.string().trim().max(100).optional();

const gpsSchema = z
  .string({ required_error: 'GPS coordinates are required.' })
  .trim()
  .refine((val) => {
    if (!GPS_COORDS_REGEX.test(val)) return false;
    const [latStr, lngStr] = val.split(',');
    const lat = Number(latStr);
    const lng = Number(lngStr);
    return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
  }, 'Invalid GPS coordinates. Expected "lat, lng" within [-90..90, -180..180].');

const percentSchema = (label) =>
  z.union([z.number(), z.string()], { required_error: `${label} is required.` })
    .transform((v) => String(v).trim())
    .refine((s) => PERCENT_REGEX.test(s), `${label} must be 0.00 to 100.00 with at most 2 decimal places.`)
    .refine((s) => {
      const [w, f = ''] = s.split('.');
      const bps = Number(w) * 100 + Number(f.padEnd(2, '0'));
      return Number.isInteger(bps) && bps >= 0 && bps <= 10000;
    }, `${label} must be between 0.00 and 100.00.`);

const positiveIntSchema = (label, max) => {
  let schema = z.coerce
    .number({ invalid_type_error: `${label} must be a number.` })
    .int(`${label} must be a whole integer.`)
    .min(1, `${label} must be at least 1.`);
  if (max != null) {
    schema = schema.max(max, `${label} must be at most ${max}.`);
  }
  return schema;
};

// ── Auth & Admin Schemas ─────────────────────────────────────────────────────
const adminRegisterSchema = z.object({
  username: z.string().trim().min(3, 'Username must be at least 3 characters.').max(50),
  password: z.string().min(8, 'Admin password must be at least 8 characters.').max(128),
});

const adminLoginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required.').max(50),
  password: z.string().min(1, 'Password is required.').max(128),
});

const stageLoginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required.').max(50),
  password: z.string().min(1, 'Password is required.').max(128),
  stage: z.enum(STAGES),
});

const createStageUserSchema = z.object({
  username: z.string().trim().min(3, 'Username must be at least 3 characters.').max(50),
  password: z.string().min(8, 'Stage user password must be at least 8 characters.').max(128),
  stage: z.enum(STAGES),
  walletAddress: z
    .string()
    .trim()
    .refine((v) => !v || ethers.isAddress(v), 'Invalid Ethereum wallet address.')
    .optional(),
});

const updateStageStatusSchema = z.object({
  isActive: z.boolean(),
});

const roleMutationSchema = z.object({
  role: z.enum([
    'FARMER', 'FARMER_ROLE',
    'PROCESSING', 'PROCESSOR', 'PROCESSOR_ROLE',
    'DISTRIBUTOR', 'DISTRIBUTOR_ROLE',
    'SUPPLIER', 'SUPPLIER_ROLE',
    'SHOPKEEPER', 'SHOPKEEPER_ROLE',
  ]),
  account: z.string().trim().refine((v) => ethers.isAddress(v), 'Invalid Ethereum account address.'),
});

// ── Supply Chain Write Schemas ───────────────────────────────────────────────
const harvestSchema = z.object({
  batch_id: safeId('batch_id'),
  farmer_id: optionalActorId('farmer_id'),
  product_name: safeText('product_name', 120),
  harvest_date: safeText('harvest_date', 32),
  gps_coordinates: gpsSchema,
  fertilizer: safeText('fertilizer', 120),
  organic_status: z.enum(['Organic', 'Non-Organic']),
  quantity_gm: positiveIntSchema('quantity_gm', 100_000_000),
});

const createPacketsSchema = z.object({
  packet_size_gm: positiveIntSchema('packet_size_gm', 100_000),
  count: positiveIntSchema('count', 500),
  processing_gps: gpsSchema,
  grinding_facility_name: safeText('grinding_facility_name', 160),
  moisture_content: percentSchema('moisture_content'),
  curcumin_content: percentSchema('curcumin_content'),
  heavy_metals: z.enum(['Pass', 'Fail']),
  physical_properties: safeText('physical_properties', 240),
  packaging_date: safeText('packaging_date', 32),
  expiry_date: safeText('expiry_date', 32),
  sending_box_code: safeText('sending_box_code', 64),
  distributor_id: safeId('distributor_id'),
});

const distributorSingleSchema = z.object({
  packet_id: safeId('packet_id', 180),
  distributor_id: optionalActorId('distributor_id'),
  gps_coordinates: gpsSchema,
  received_box_code: safeText('received_box_code', 64),
  dispatch_date: safeText('dispatch_date', 32),
  sending_box_code: safeText('sending_box_code', 64),
  supplier_id: safeId('supplier_id'),
});

const distributorReceiveSchema = z.object({
  batch_id: safeId('batch_id'),
  farmer_id: z.string().trim().max(100).optional(),
  count: positiveIntSchema('count', 100),
  distributor_id: optionalActorId('distributor_id'),
  gps_coordinates: gpsSchema,
  received_box_code: safeText('received_box_code', 64),
  dispatch_date: safeText('dispatch_date', 32),
  sending_box_code: safeText('sending_box_code', 64),
  supplier_id: safeId('supplier_id'),
});

const supplierSingleSchema = z.object({
  packet_id: safeId('packet_id', 180),
  supplier_id: optionalActorId('supplier_id'),
  received_box_code: safeText('received_box_code', 64),
  gps_coordinates: gpsSchema,
  receipt_date: safeText('receipt_date', 32),
  shopkeeper_id: safeId('shopkeeper_id'),
});

const supplierReceiveSchema = z.object({
  batch_id: safeId('batch_id'),
  farmer_id: z.string().trim().max(100).optional(),
  count: positiveIntSchema('count', 100),
  supplier_id: optionalActorId('supplier_id'),
  received_box_code: safeText('received_box_code', 64),
  gps_coordinates: gpsSchema,
  receipt_date: safeText('receipt_date', 32),
  shopkeeper_id: safeId('shopkeeper_id'),
});

const shopkeeperSingleSchema = z.object({
  packet_id: safeId('packet_id', 180),
  shopkeeper_id: optionalActorId('shopkeeper_id'),
  gps_coordinates: gpsSchema,
  date_received: safeText('date_received', 32),
});

const shopkeeperReceiveSchema = z.object({
  batch_id: safeId('batch_id'),
  farmer_id: z.string().trim().max(100).optional(),
  count: positiveIntSchema('count', 100),
  shopkeeper_id: optionalActorId('shopkeeper_id'),
  gps_coordinates: gpsSchema,
  date_received: safeText('date_received', 32),
});

const markSoldSchema = z.object({
  shopkeeper_id: optionalActorId('shopkeeper_id'),
});

/**
 * Express middleware that parses req.body with a Zod schema and attaches req.validatedBody.
 */
function validateBody(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return next(result.error);
    }
    req.validatedBody = result.data;
    return next();
  };
}

module.exports = {
  STAGES,
  adminRegisterSchema,
  adminLoginSchema,
  stageLoginSchema,
  createStageUserSchema,
  updateStageStatusSchema,
  roleMutationSchema,
  harvestSchema,
  createPacketsSchema,
  distributorSingleSchema,
  distributorReceiveSchema,
  supplierSingleSchema,
  supplierReceiveSchema,
  shopkeeperSingleSchema,
  shopkeeperReceiveSchema,
  markSoldSchema,
  validateBody,
};
