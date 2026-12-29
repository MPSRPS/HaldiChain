// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";

/**
 * @title TurmericSupplyChain
 * @notice Farm-to-shelf provenance ledger for turmeric supply chains with:
 *         - Role-based access control & emergency pause
 *         - Globally unique, immutable harvest batches & on-chain mass balance (8% processing loss)
 *         - Fixed-point x100 basis points (0..10000 = 0.00%..100.00%) for lab metrics
 *         - Strict sequential packet lifecycle (Processing -> Distributor -> Supplier -> Shopkeeper)
 *         - Immutable stage provenance & atomic batch handoffs
 *         - One-way shopkeeper sale finality with shopkeeper ownership check & timestamp
 */
contract TurmericSupplyChain is AccessControl, Pausable {
    bytes32 public constant FARMER_ROLE = keccak256("FARMER_ROLE");
    bytes32 public constant PROCESSOR_ROLE = keccak256("PROCESSOR_ROLE");
    bytes32 public constant DISTRIBUTOR_ROLE = keccak256("DISTRIBUTOR_ROLE");
    bytes32 public constant SUPPLIER_ROLE = keccak256("SUPPLIER_ROLE");
    bytes32 public constant SHOPKEEPER_ROLE = keccak256("SHOPKEEPER_ROLE");

    uint256 public constant PROCESSING_LOSS_PERCENT = 8;
    uint256 public constant MAX_BPS = 10000; // 100.00%
    uint256 public constant MAX_PACKETS_PER_TX = 500;
    uint256 public constant MAX_HANDOFF_BATCH_SIZE = 100;

    enum Stage {
        None,
        Processing,
        Distributor,
        Supplier,
        Shopkeeper
    }

    struct Packet {
        string unique_packet_id;
        string batch_id;
        string current_stage;
        bool exists;
    }

    struct Harvest {
        string farmer_id;
        string product_name;
        string batch_id;
        string harvest_date;
        string gps_coordinates;
        string fertilizer;
        string organic_status;
        uint256 quantity_gm; // Raw turmeric weight in grams (before 8% processing loss)
    }

    struct Processing {
        string batch_id;
        string processing_gps;
        string grinding_facility_name;
        uint256 moisture_content_bps; // 0..10000 (e.g., 550 = 5.50%)
        uint256 curcumin_content_bps; // 0..10000 (e.g., 325 = 3.25%)
        string heavy_metals;
        string physical_properties;
        string packaging_date;
        string packaging_unit;
        string packet_id;
        string expiry_date;
        string sending_box_code;
        string distributor_id;
    }

    struct BatchProcessing {
        string batch_id;
        string processing_gps;
        string grinding_facility_name;
        uint256 moisture_content_bps; // 0..10000 (e.g., 550 = 5.50%)
        uint256 curcumin_content_bps; // 0..10000 (e.g., 325 = 3.25%)
        string heavy_metals;
        string physical_properties;
        string packaging_date;
        string packaging_unit;
        string expiry_date;
        string sending_box_code;
        string distributor_id;
    }

    struct Distributor {
        string distributor_id;
        string gps_coordinates;
        string received_box_code;
        string dispatch_date;
        string sending_box_code;
        string supplier_id;
    }

    struct Supplier {
        string supplier_id;
        string received_box_code;
        string gps_coordinates;
        string receipt_date;
        string shopkeeper_id;
        string packet_id;
    }

    struct Shopkeeper {
        string shopkeeper_id;
        string packet_id;
        string gps_coordinates;
        string date_received;
    }

    // Core provenance mappings
    mapping(string => Packet) private packets;
    mapping(string => Stage) private packetStage;
    mapping(string => Harvest) private harvests;
    mapping(string => Processing) private processings;
    mapping(string => BatchProcessing) private batchProcessings;
    mapping(string => Distributor) private distributors;
    mapping(string => Supplier) private suppliers;
    mapping(string => Shopkeeper) private shopkeepers;

    // Existence & immutability flags
    mapping(string => bool) private batchIds;
    mapping(string => mapping(string => bool)) private farmerBatches;
    mapping(string => bool) private farmers;
    mapping(string => bool) public batchProcessingExists;
    mapping(string => bool) private packetExists;
    mapping(string => bool) private distributorRecorded;
    mapping(string => bool) private supplierRecorded;
    mapping(string => bool) private shopkeeperRecorded;

    // On-chain inventory & mass-balance accounting
    mapping(string => uint256) public batchPacketCount;
    mapping(string => uint256) public batchAvailableGm;
    mapping(string => uint256) public batchUsedGm;

    // One-way retail sale state
    mapping(string => bool) private packetSold;
    mapping(string => uint256) private packetSoldAt;

    // Events
    event HarvestRecorded(
        string farmer_id,
        string batch_id,
        uint256 quantity_gm,
        uint256 available_gm,
        uint256 timestamp
    );
    event BatchProcessingRecorded(
        string batch_id,
        uint256 moisture_content_bps,
        uint256 curcumin_content_bps,
        uint256 timestamp
    );
    event PacketRegistered(string indexed unique_packet_id, string batch_id, string current_stage);
    event PacketRegisteredPlain(string unique_packet_id, string batch_id, string current_stage);
    event PacketStageUpdated(string indexed unique_packet_id, string previous_stage, string new_stage);
    event PacketStageUpdatedPlain(string unique_packet_id, string previous_stage, string new_stage);
    event PacketCountUpdated(string indexed batch_id, uint256 count);
    event PacketSold(
        string indexed packet_id,
        string indexed batch_id,
        string shopkeeper_id,
        uint256 timestamp
    );

    // Custom errors
    error EmptyString(string field);
    error BatchIdMismatch();
    error BatchAlreadyExists(string batchId);
    error BatchNotFound(string batchId);
    error BatchProcessingAlreadyExists(string batchId);
    error BatchProcessingRequired(string batchId);
    error InvalidQuantity();
    error InvalidBasisPoints(string field, uint256 value);
    error InvalidCount(uint256 count);
    error InsufficientBatchStock(uint256 requestedGm, uint256 remainingGm);
    error FarmerMismatch();
    error PacketAlreadyExists(string packetId);
    error PacketNotFound(string packetId);
    error InvalidStageTransition(string packetId, Stage current, Stage expected);
    error StageAlreadyRecorded(string packetId, Stage stage);
    error PacketAlreadySold(string packetId);
    error ShopkeeperMismatch(string packetId);

    constructor(address admin) {
        if (admin == address(0)) revert EmptyString("admin");
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    // ---------------- EMERGENCY PAUSE ----------------
    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    // ---------------- INTERNAL HELPERS ----------------
    function _requireNonEmpty(string memory value, string memory field) internal pure {
        if (bytes(value).length == 0) revert EmptyString(field);
    }

    function _equals(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    function _registerPacket(string memory packetId, string memory batchId) internal {
        if (packetExists[packetId]) revert PacketAlreadyExists(packetId);
        packetExists[packetId] = true;
        batchPacketCount[batchId] += 1;
        packets[packetId] = Packet(packetId, batchId, "processing", true);
        packetStage[packetId] = Stage.Processing;
        emit PacketRegistered(packetId, batchId, "processing");
        emit PacketRegisteredPlain(packetId, batchId, "processing");
    }

    function _recordDistributor(string memory packetId, Distributor memory d) internal {
        if (!packets[packetId].exists) revert PacketNotFound(packetId);
        if (distributorRecorded[packetId]) revert StageAlreadyRecorded(packetId, Stage.Distributor);
        if (packetStage[packetId] != Stage.Processing) {
            revert InvalidStageTransition(packetId, packetStage[packetId], Stage.Processing);
        }

        distributorRecorded[packetId] = true;
        distributors[packetId] = d;
        packets[packetId].current_stage = "distributor";
        packetStage[packetId] = Stage.Distributor;

        emit PacketStageUpdated(packetId, "processing", "distributor");
        emit PacketStageUpdatedPlain(packetId, "processing", "distributor");
    }

    function _recordSupplier(string memory packetId, Supplier memory s) internal {
        if (!packets[packetId].exists) revert PacketNotFound(packetId);
        if (supplierRecorded[packetId]) revert StageAlreadyRecorded(packetId, Stage.Supplier);
        if (packetStage[packetId] != Stage.Distributor) {
            revert InvalidStageTransition(packetId, packetStage[packetId], Stage.Distributor);
        }

        s.packet_id = packetId;
        supplierRecorded[packetId] = true;
        suppliers[packetId] = s;
        packets[packetId].current_stage = "supplier";
        packetStage[packetId] = Stage.Supplier;

        emit PacketStageUpdated(packetId, "distributor", "supplier");
        emit PacketStageUpdatedPlain(packetId, "distributor", "supplier");
    }

    function _recordShopkeeper(string memory packetId, Shopkeeper memory sh) internal {
        if (!packets[packetId].exists) revert PacketNotFound(packetId);
        if (shopkeeperRecorded[packetId]) revert StageAlreadyRecorded(packetId, Stage.Shopkeeper);
        if (packetStage[packetId] != Stage.Supplier) {
            revert InvalidStageTransition(packetId, packetStage[packetId], Stage.Supplier);
        }

        sh.packet_id = packetId;
        shopkeeperRecorded[packetId] = true;
        shopkeepers[packetId] = sh;
        packets[packetId].current_stage = "shopkeeper";
        packetStage[packetId] = Stage.Shopkeeper;

        emit PacketStageUpdated(packetId, "supplier", "shopkeeper");
        emit PacketStageUpdatedPlain(packetId, "supplier", "shopkeeper");
    }

    function _validateDistributor(Distributor memory d) internal pure {
        _requireNonEmpty(d.distributor_id, "distributor_id");
        _requireNonEmpty(d.gps_coordinates, "gps_coordinates");
        _requireNonEmpty(d.received_box_code, "received_box_code");
        _requireNonEmpty(d.dispatch_date, "dispatch_date");
        _requireNonEmpty(d.sending_box_code, "sending_box_code");
        _requireNonEmpty(d.supplier_id, "supplier_id");
    }

    function _validateSupplier(Supplier memory s) internal pure {
        _requireNonEmpty(s.supplier_id, "supplier_id");
        _requireNonEmpty(s.received_box_code, "received_box_code");
        _requireNonEmpty(s.gps_coordinates, "gps_coordinates");
        _requireNonEmpty(s.receipt_date, "receipt_date");
        _requireNonEmpty(s.shopkeeper_id, "shopkeeper_id");
    }

    function _validateShopkeeper(Shopkeeper memory sh) internal pure {
        _requireNonEmpty(sh.shopkeeper_id, "shopkeeper_id");
        _requireNonEmpty(sh.gps_coordinates, "gps_coordinates");
        _requireNonEmpty(sh.date_received, "date_received");
    }

    // ---------------- WRITE FUNCTIONS ----------------
    function addHarvest(string calldata batch_id, Harvest calldata h)
        external
        onlyRole(FARMER_ROLE)
        whenNotPaused
    {
        _requireNonEmpty(batch_id, "batch_id");
        if (!_equals(h.batch_id, batch_id)) revert BatchIdMismatch();
        // Global uniqueness prevents cross-farmer overwrites and delimiter collisions
        if (batchIds[batch_id]) revert BatchAlreadyExists(batch_id);

        _requireNonEmpty(h.farmer_id, "farmer_id");
        _requireNonEmpty(h.product_name, "product_name");
        _requireNonEmpty(h.harvest_date, "harvest_date");
        _requireNonEmpty(h.gps_coordinates, "gps_coordinates");
        _requireNonEmpty(h.fertilizer, "fertilizer");
        _requireNonEmpty(h.organic_status, "organic_status");
        if (h.quantity_gm == 0) revert InvalidQuantity();

        uint256 availableGm = (h.quantity_gm * (100 - PROCESSING_LOSS_PERCENT)) / 100;

        farmers[h.farmer_id] = true;
        batchIds[batch_id] = true;
        farmerBatches[h.farmer_id][batch_id] = true;
        harvests[batch_id] = h;
        batchAvailableGm[batch_id] = availableGm;

        emit HarvestRecorded(h.farmer_id, batch_id, h.quantity_gm, availableGm, block.timestamp);
    }

    function setBatchProcessing(string calldata batch_id, BatchProcessing calldata bp)
        external
        onlyRole(PROCESSOR_ROLE)
        whenNotPaused
    {
        if (!_equals(bp.batch_id, batch_id)) revert BatchIdMismatch();
        if (!batchIds[batch_id]) revert BatchNotFound(batch_id);
        if (batchProcessingExists[batch_id]) revert BatchProcessingAlreadyExists(batch_id);

        _requireNonEmpty(bp.processing_gps, "processing_gps");
        _requireNonEmpty(bp.grinding_facility_name, "grinding_facility_name");
        if (bp.moisture_content_bps > MAX_BPS) {
            revert InvalidBasisPoints("moisture_content_bps", bp.moisture_content_bps);
        }
        if (bp.curcumin_content_bps > MAX_BPS) {
            revert InvalidBasisPoints("curcumin_content_bps", bp.curcumin_content_bps);
        }
        _requireNonEmpty(bp.heavy_metals, "heavy_metals");
        _requireNonEmpty(bp.physical_properties, "physical_properties");
        _requireNonEmpty(bp.packaging_date, "packaging_date");
        _requireNonEmpty(bp.packaging_unit, "packaging_unit");
        _requireNonEmpty(bp.expiry_date, "expiry_date");
        _requireNonEmpty(bp.sending_box_code, "sending_box_code");
        _requireNonEmpty(bp.distributor_id, "distributor_id");

        batchProcessingExists[batch_id] = true;
        batchProcessings[batch_id] = bp;

        emit BatchProcessingRecorded(
            batch_id,
            bp.moisture_content_bps,
            bp.curcumin_content_bps,
            block.timestamp
        );
    }

    /// @notice Create multiple packets atomically with on-chain mass-balance enforcement.
    function createPackets(
        string calldata batch_id,
        string calldata farmer_id,
        uint256 count,
        uint256 weightPerPacketGm
    ) external onlyRole(PROCESSOR_ROLE) whenNotPaused {
        if (!batchIds[batch_id]) revert BatchNotFound(batch_id);
        if (!batchProcessingExists[batch_id]) revert BatchProcessingRequired(batch_id);
        if (!_equals(harvests[batch_id].farmer_id, farmer_id)) revert FarmerMismatch();
        if (count == 0 || count > MAX_PACKETS_PER_TX) revert InvalidCount(count);
        if (weightPerPacketGm == 0) revert InvalidQuantity();

        uint256 requiredGm = count * weightPerPacketGm;
        uint256 remainingGm = batchAvailableGm[batch_id] - batchUsedGm[batch_id];
        if (requiredGm > remainingGm) {
            revert InsufficientBatchStock(requiredGm, remainingGm);
        }

        batchUsedGm[batch_id] += requiredGm;

        uint256 startIndex = batchPacketCount[batch_id];
        string memory ts = _uint2str(block.timestamp);
        string memory wtStr = _uint2str(weightPerPacketGm);

        for (uint256 i = 0; i < count; i++) {
            uint256 seq = startIndex + i + 1;
            string memory packetId = string(
                abi.encodePacked(farmer_id, "-", batch_id, "-", wtStr, "g-", _padSeq(seq), "-", ts)
            );
            _registerPacket(packetId, batch_id);
        }

        emit PacketCountUpdated(batch_id, batchPacketCount[batch_id]);
    }

    function addDistributor(string calldata packet_id, Distributor calldata d)
        external
        onlyRole(DISTRIBUTOR_ROLE)
        whenNotPaused
    {
        _validateDistributor(d);
        _recordDistributor(packet_id, d);
    }

    function distributorReceiveBatch(string[] calldata packet_ids, Distributor calldata d)
        external
        onlyRole(DISTRIBUTOR_ROLE)
        whenNotPaused
    {
        if (packet_ids.length == 0 || packet_ids.length > MAX_HANDOFF_BATCH_SIZE) {
            revert InvalidCount(packet_ids.length);
        }
        _validateDistributor(d);
        for (uint256 i = 0; i < packet_ids.length; i++) {
            _recordDistributor(packet_ids[i], d);
        }
    }

    function addSupplier(string calldata packet_id, Supplier calldata s)
        external
        onlyRole(SUPPLIER_ROLE)
        whenNotPaused
    {
        _validateSupplier(s);
        _recordSupplier(packet_id, s);
    }

    function supplierReceiveBatch(string[] calldata packet_ids, Supplier calldata s)
        external
        onlyRole(SUPPLIER_ROLE)
        whenNotPaused
    {
        if (packet_ids.length == 0 || packet_ids.length > MAX_HANDOFF_BATCH_SIZE) {
            revert InvalidCount(packet_ids.length);
        }
        _validateSupplier(s);
        for (uint256 i = 0; i < packet_ids.length; i++) {
            _recordSupplier(packet_ids[i], s);
        }
    }

    function addShopkeeper(string calldata packet_id, Shopkeeper calldata sh)
        external
        onlyRole(SHOPKEEPER_ROLE)
        whenNotPaused
    {
        _validateShopkeeper(sh);
        _recordShopkeeper(packet_id, sh);
    }

    function shopkeeperReceiveBatch(string[] calldata packet_ids, Shopkeeper calldata sh)
        external
        onlyRole(SHOPKEEPER_ROLE)
        whenNotPaused
    {
        if (packet_ids.length == 0 || packet_ids.length > MAX_HANDOFF_BATCH_SIZE) {
            revert InvalidCount(packet_ids.length);
        }
        _validateShopkeeper(sh);
        for (uint256 i = 0; i < packet_ids.length; i++) {
            _recordShopkeeper(packet_ids[i], sh);
        }
    }

    // ---------------- SHOPKEEPER SALE (ONE-WAY, OWNER-VERIFIED) ----------------
    function markPacketSold(string calldata packet_id, string calldata shopkeeper_id)
        external
        onlyRole(SHOPKEEPER_ROLE)
        whenNotPaused
    {
        if (!packets[packet_id].exists) revert PacketNotFound(packet_id);
        if (packetStage[packet_id] != Stage.Shopkeeper) {
            revert InvalidStageTransition(packet_id, packetStage[packet_id], Stage.Shopkeeper);
        }
        if (packetSold[packet_id]) revert PacketAlreadySold(packet_id);
        _requireNonEmpty(shopkeeper_id, "shopkeeper_id");
        if (!_equals(shopkeepers[packet_id].shopkeeper_id, shopkeeper_id)) {
            revert ShopkeeperMismatch(packet_id);
        }

        packetSold[packet_id] = true;
        packetSoldAt[packet_id] = block.timestamp;
        emit PacketSold(packet_id, packets[packet_id].batch_id, shopkeeper_id, block.timestamp);
    }

    // ---------------- READ FUNCTIONS ----------------
    function getPacket(string calldata packet_id) external view returns (Packet memory) {
        return packets[packet_id];
    }

    function getPacketStage(string calldata packet_id) external view returns (Stage) {
        return packetStage[packet_id];
    }

    function getHarvest(string calldata batch_id) external view returns (Harvest memory) {
        return harvests[batch_id];
    }

    function getHarvestForBatch(string calldata batch_id) external view returns (Harvest memory) {
        return harvests[batch_id];
    }

    function getProcessing(string calldata batch_id) external view returns (Processing memory) {
        return processings[batch_id];
    }

    function getBatchProcessing(string calldata batch_id) external view returns (BatchProcessing memory) {
        return batchProcessings[batch_id];
    }

    function getDistributor(string calldata packet_id) external view returns (Distributor memory) {
        return distributors[packet_id];
    }

    function getSupplier(string calldata packet_id) external view returns (Supplier memory) {
        return suppliers[packet_id];
    }

    function getShopkeeper(string calldata packet_id) external view returns (Shopkeeper memory) {
        return shopkeepers[packet_id];
    }

    function getBatchPacketCount(string calldata batch_id) external view returns (uint256) {
        return batchPacketCount[batch_id];
    }

    function getBatchStock(string calldata batch_id)
        external
        view
        returns (uint256 quantityGm, uint256 availableGm, uint256 usedGm, uint256 remainingGm)
    {
        quantityGm = harvests[batch_id].quantity_gm;
        availableGm = batchAvailableGm[batch_id];
        usedGm = batchUsedGm[batch_id];
        remainingGm = availableGm - usedGm;
    }

    function getSaleInfo(string calldata packet_id)
        external
        view
        returns (bool sold, uint256 soldAt, string memory shopkeeperId)
    {
        return (packetSold[packet_id], packetSoldAt[packet_id], shopkeepers[packet_id].shopkeeper_id);
    }

    function batchExists(string calldata batch_id) external view returns (bool) {
        return batchIds[batch_id];
    }

    function packetIdExists(string calldata packet_id) external view returns (bool) {
        return packetExists[packet_id];
    }

    function checkFarmerBatchExists(string calldata farmer_id, string calldata batch_id)
        external
        view
        returns (bool)
    {
        return farmerBatches[farmer_id][batch_id];
    }

    function isPacketSold(string calldata packet_id) external view returns (bool) {
        return packetSold[packet_id];
    }

    // ---------------- STRING HELPERS ----------------
    function _padSeq(uint256 _i) internal pure returns (string memory) {
        if (_i == 0) return "000";
        string memory s = _uint2str(_i);
        if (bytes(s).length >= 3) return s;
        if (bytes(s).length == 1) return string(abi.encodePacked("00", s));
        return string(abi.encodePacked("0", s));
    }

    function _uint2str(uint256 _i) internal pure returns (string memory) {
        if (_i == 0) return "0";
        uint256 j = _i;
        uint256 len;
        while (j != 0) {
            len++;
            j /= 10;
        }
        bytes memory b = new bytes(len);
        uint256 k = len;
        j = _i;
        while (j != 0) {
            k -= 1;
            b[k] = bytes1(uint8(48 + (j % 10)));
            j /= 10;
        }
        return string(b);
    }
}
