const { expect } = require("chai");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");
const { ethers } = require("hardhat");

describe("TurmericSupplyChain", function () {
  async function deployFixture() {
    const [admin, farmer, processor, distributor, supplier, shopkeeper, otherShopkeeper, stranger] =
      await ethers.getSigners();

    const Factory = await ethers.getContractFactory("TurmericSupplyChain");
    const contract = await Factory.deploy(admin.address);
    await contract.waitForDeployment();

    // Grant distinct role signers to prove RBAC strictly
    await contract.connect(admin).grantRole(await contract.FARMER_ROLE(), farmer.address);
    await contract.connect(admin).grantRole(await contract.PROCESSOR_ROLE(), processor.address);
    await contract.connect(admin).grantRole(await contract.DISTRIBUTOR_ROLE(), distributor.address);
    await contract.connect(admin).grantRole(await contract.SUPPLIER_ROLE(), supplier.address);
    await contract.connect(admin).grantRole(await contract.SHOPKEEPER_ROLE(), shopkeeper.address);
    await contract.connect(admin).grantRole(await contract.SHOPKEEPER_ROLE(), otherShopkeeper.address);

    const sampleHarvest = {
      farmer_id: "farmer1",
      product_name: "Sangli Turmeric",
      batch_id: "B001",
      harvest_date: "2026-12-21",
      gps_coordinates: "16.852400, 74.581500",
      fertilizer: "Organic Compost",
      organic_status: "Organic",
      quantity_gm: 1000, // 8% loss => 920 gm available
    };

    const sampleProcessing = {
      batch_id: "B001",
      processing_gps: "16.855000, 74.590000",
      grinding_facility_name: "Sri Ram Grinding Unit",
      moisture_content_bps: 550, // 5.50%
      curcumin_content_bps: 325, // 3.25%
      heavy_metals: "Pass",
      physical_properties: "Fine golden powder",
      packaging_date: "2026-12-23",
      packaging_unit: "100g",
      expiry_date: "2027-12-23",
      sending_box_code: "BOX-P1",
      distributor_id: "dist1",
    };

    const sampleDistributor = {
      distributor_id: "dist1",
      gps_coordinates: "18.520400, 73.856700",
      received_box_code: "BOX-P1",
      dispatch_date: "2026-12-24",
      sending_box_code: "BOX-D1",
      supplier_id: "sup1",
    };

    const sampleSupplier = {
      supplier_id: "sup1",
      received_box_code: "BOX-D1",
      gps_coordinates: "19.076000, 72.877700",
      receipt_date: "2026-12-25",
      shopkeeper_id: "shop1",
      packet_id: "",
    };

    const sampleShopkeeper = {
      shopkeeper_id: "shop1",
      packet_id: "",
      gps_coordinates: "19.080000, 72.880000",
      date_received: "2026-12-26",
    };

    return {
      contract,
      admin,
      farmer,
      processor,
      distributor,
      supplier,
      shopkeeper,
      otherShopkeeper,
      stranger,
      sampleHarvest,
      sampleProcessing,
      sampleDistributor,
      sampleSupplier,
      sampleShopkeeper,
    };
  }

  async function harvestAndMintPackets(ctx, count = 3, weightGm = 100) {
    const { contract, farmer, processor, sampleHarvest, sampleProcessing } = ctx;
    await contract.connect(farmer).addHarvest(sampleHarvest.batch_id, sampleHarvest);
    await contract.connect(processor).setBatchProcessing(sampleProcessing.batch_id, sampleProcessing);
    const tx = await contract
      .connect(processor)
      .createPackets(sampleHarvest.batch_id, sampleHarvest.farmer_id, count, weightGm);
    const receipt = await tx.wait();

    const packetIds = [];
    for (const log of receipt.logs) {
      try {
        const parsed = contract.interface.parseLog({ topics: log.topics, data: log.data });
        if (parsed && parsed.name === "PacketRegisteredPlain") {
          packetIds.push(parsed.args.unique_packet_id);
        }
      } catch (_) {}
    }
    return packetIds;
  }

  describe("Deployment & AccessControl", function () {
    it("reverts if deployed with zero admin address", async function () {
      const Factory = await ethers.getContractFactory("TurmericSupplyChain");
      await expect(Factory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        Factory,
        "EmptyString"
      );
    });

    it("blocks unauthorized accounts on all stage write functions", async function () {
      const { contract, stranger, sampleHarvest, sampleProcessing, sampleDistributor, sampleSupplier, sampleShopkeeper } =
        await loadFixture(deployFixture);

      await expect(contract.connect(stranger).addHarvest("B001", sampleHarvest))
        .to.be.revertedWithCustomError(contract, "AccessControlUnauthorizedAccount");
      await expect(contract.connect(stranger).setBatchProcessing("B001", sampleProcessing))
        .to.be.revertedWithCustomError(contract, "AccessControlUnauthorizedAccount");
      await expect(contract.connect(stranger).createPackets("B001", "farmer1", 1, 100))
        .to.be.revertedWithCustomError(contract, "AccessControlUnauthorizedAccount");
      await expect(contract.connect(stranger).addDistributor("p1", sampleDistributor))
        .to.be.revertedWithCustomError(contract, "AccessControlUnauthorizedAccount");
      await expect(contract.connect(stranger).addSupplier("p1", sampleSupplier))
        .to.be.revertedWithCustomError(contract, "AccessControlUnauthorizedAccount");
      await expect(contract.connect(stranger).addShopkeeper("p1", sampleShopkeeper))
        .to.be.revertedWithCustomError(contract, "AccessControlUnauthorizedAccount");
      await expect(contract.connect(stranger).markPacketSold("p1", "shop1"))
        .to.be.revertedWithCustomError(contract, "AccessControlUnauthorizedAccount");
    });

    it("supports admin pause/unpause emergency circuit breaker", async function () {
      const { contract, admin, farmer, stranger, sampleHarvest } = await loadFixture(deployFixture);

      await expect(contract.connect(stranger).pause())
        .to.be.revertedWithCustomError(contract, "AccessControlUnauthorizedAccount");

      await contract.connect(admin).pause();
      await expect(contract.connect(farmer).addHarvest("B001", sampleHarvest))
        .to.be.revertedWithCustomError(contract, "EnforcedPause");

      await contract.connect(admin).unpause();
      await expect(contract.connect(farmer).addHarvest("B001", sampleHarvest))
        .to.emit(contract, "HarvestRecorded");
    });
  });

  describe("Harvest Integrity & Global Batch Uniqueness", function () {
    it("records harvest and initializes 8% loss mass balance", async function () {
      const { contract, farmer, sampleHarvest } = await loadFixture(deployFixture);
      await contract.connect(farmer).addHarvest("B001", sampleHarvest);

      const stock = await contract.getBatchStock("B001");
      expect(stock.quantityGm).to.equal(1000n);
      expect(stock.availableGm).to.equal(920n);
      expect(stock.usedGm).to.equal(0n);
      expect(stock.remainingGm).to.equal(920n);
      expect(await contract.batchExists("B001")).to.equal(true);
      expect(await contract.checkFarmerBatchExists("farmer1", "B001")).to.equal(true);
      expect(await contract.checkFarmerBatchExists("farmer2", "B001")).to.equal(false);
    });

    it("prevents cross-farmer batch_id overwrite (fixes SEC-05 / BUG-07)", async function () {
      const { contract, farmer, sampleHarvest } = await loadFixture(deployFixture);
      await contract.connect(farmer).addHarvest("B001", sampleHarvest);

      const hijacked = { ...sampleHarvest, farmer_id: "farmer2" };
      await expect(contract.connect(farmer).addHarvest("B001", hijacked))
        .to.be.revertedWithCustomError(contract, "BatchAlreadyExists");

      expect((await contract.getHarvest("B001")).farmer_id).to.equal("farmer1");
    });

    it("rejects mismatched batch_id, zero quantity, and empty required fields", async function () {
      const { contract, farmer, sampleHarvest } = await loadFixture(deployFixture);

      await expect(contract.connect(farmer).addHarvest("OTHER", sampleHarvest))
        .to.be.revertedWithCustomError(contract, "BatchIdMismatch");

      await expect(
        contract.connect(farmer).addHarvest("B001", { ...sampleHarvest, quantity_gm: 0 })
      ).to.be.revertedWithCustomError(contract, "InvalidQuantity");

      await expect(
        contract.connect(farmer).addHarvest("B001", { ...sampleHarvest, fertilizer: "" })
      ).to.be.revertedWithCustomError(contract, "EmptyString");

      await expect(
        contract.connect(farmer).addHarvest("B001", { ...sampleHarvest, gps_coordinates: "" })
      ).to.be.revertedWithCustomError(contract, "EmptyString");
    });
  });

  describe("Processing Lab Metrics (bps x100) & Immutability", function () {
    it("stores exact x100 basis points for decimal percentages and blocks overwrites", async function () {
      const { contract, farmer, processor, sampleHarvest, sampleProcessing } =
        await loadFixture(deployFixture);

      await contract.connect(farmer).addHarvest("B001", sampleHarvest);
      await expect(contract.connect(processor).setBatchProcessing("B001", sampleProcessing))
        .to.emit(contract, "BatchProcessingRecorded");

      const bp = await contract.getBatchProcessing("B001");
      expect(bp.moisture_content_bps).to.equal(550n); // 5.50%
      expect(bp.curcumin_content_bps).to.equal(325n); // 3.25%
      expect(await contract.batchProcessingExists("B001")).to.equal(true);

      await expect(
        contract.connect(processor).setBatchProcessing("B001", {
          ...sampleProcessing,
          moisture_content_bps: 100,
        })
      ).to.be.revertedWithCustomError(contract, "BatchProcessingAlreadyExists");
    });

    it("rejects basis points > 10000 (>100.00%)", async function () {
      const { contract, farmer, processor, sampleHarvest, sampleProcessing } =
        await loadFixture(deployFixture);

      await contract.connect(farmer).addHarvest("B001", sampleHarvest);

      await expect(
        contract.connect(processor).setBatchProcessing("B001", {
          ...sampleProcessing,
          moisture_content_bps: 10001,
        })
      ).to.be.revertedWithCustomError(contract, "InvalidBasisPoints");

      await expect(
        contract.connect(processor).setBatchProcessing("B001", {
          ...sampleProcessing,
          curcumin_content_bps: 10001,
        })
      ).to.be.revertedWithCustomError(contract, "InvalidBasisPoints");
    });
  });

  describe("Packet Minting & On-Chain Mass Balance", function () {
    it("requires batch processing before minting packets", async function () {
      const { contract, farmer, processor, sampleHarvest } = await loadFixture(deployFixture);
      await contract.connect(farmer).addHarvest("B001", sampleHarvest);

      await expect(contract.connect(processor).createPackets("B001", "farmer1", 1, 100))
        .to.be.revertedWithCustomError(contract, "BatchProcessingRequired");
    });

    it("enforces farmer_id match and available grams (920g cap on 1000g harvest)", async function () {
      const { contract, farmer, processor, sampleHarvest, sampleProcessing } =
        await loadFixture(deployFixture);

      await contract.connect(farmer).addHarvest("B001", sampleHarvest);
      await contract.connect(processor).setBatchProcessing("B001", sampleProcessing);

      await expect(contract.connect(processor).createPackets("B001", "wrongFarmer", 1, 100))
        .to.be.revertedWithCustomError(contract, "FarmerMismatch");

      // 10 * 100g = 1000g > 920g available
      await expect(contract.connect(processor).createPackets("B001", "farmer1", 10, 100))
        .to.be.revertedWithCustomError(contract, "InsufficientBatchStock");

      // 9 * 100g = 900g <= 920g OK
      await contract.connect(processor).createPackets("B001", "farmer1", 9, 100);
      const stock = await contract.getBatchStock("B001");
      expect(stock.usedGm).to.equal(900n);
      expect(stock.remainingGm).to.equal(20n);
      expect(await contract.getBatchPacketCount("B001")).to.equal(9n);

      // Even 1 * 50g now fails (50 > 20 remaining)
      await expect(contract.connect(processor).createPackets("B001", "farmer1", 1, 50))
        .to.be.revertedWithCustomError(contract, "InsufficientBatchStock");
    });
  });

  describe("Lifecycle State Machine, Atomic Batch Handoffs & Sale Finality", function () {
    it("completes full farm-to-sale lifecycle atomically across batches", async function () {
      const ctx = await loadFixture(deployFixture);
      const { contract, distributor, supplier, shopkeeper, sampleDistributor, sampleSupplier, sampleShopkeeper } = ctx;

      const ids = await harvestAndMintPackets(ctx, 3, 100);
      expect(ids.length).to.equal(3);

      await contract.connect(distributor).distributorReceiveBatch(ids, sampleDistributor);
      for (const id of ids) {
        expect((await contract.getPacket(id)).current_stage).to.equal("distributor");
      }

      await contract.connect(supplier).supplierReceiveBatch(ids, sampleSupplier);
      for (const id of ids) {
        expect((await contract.getPacket(id)).current_stage).to.equal("supplier");
        expect((await contract.getSupplier(id)).packet_id).to.equal(id);
      }

      await contract.connect(shopkeeper).shopkeeperReceiveBatch(ids, sampleShopkeeper);
      for (const id of ids) {
        expect((await contract.getPacket(id)).current_stage).to.equal("shopkeeper");
        expect((await contract.getShopkeeper(id)).packet_id).to.equal(id);
      }

      // Mark packet[0] sold
      await expect(contract.connect(shopkeeper).markPacketSold(ids[0], "shop1"))
        .to.emit(contract, "PacketSold");

      const sale = await contract.getSaleInfo(ids[0]);
      expect(sale.sold).to.equal(true);
      expect(sale.soldAt).to.be.gt(0n);
      expect(sale.shopkeeperId).to.equal("shop1");
      expect(await contract.isPacketSold(ids[0])).to.equal(true);
      expect(await contract.isPacketSold(ids[1])).to.equal(false);

      // Cannot double-sell
      await expect(contract.connect(shopkeeper).markPacketSold(ids[0], "shop1"))
        .to.be.revertedWithCustomError(contract, "PacketAlreadySold");
    });

    it("blocks skipping stages, non-existent packets, overwrites, and wrong shopkeeper sale", async function () {
      const ctx = await loadFixture(deployFixture);
      const { contract, distributor, supplier, shopkeeper, otherShopkeeper, sampleDistributor, sampleSupplier, sampleShopkeeper } = ctx;

      const ids = await harvestAndMintPackets(ctx, 2, 100);

      // Non-existent packet
      await expect(contract.connect(distributor).addDistributor("fake-id", sampleDistributor))
        .to.be.revertedWithCustomError(contract, "PacketNotFound");

      // Cannot skip distributor -> go straight to supplier
      await expect(contract.connect(supplier).addSupplier(ids[0], sampleSupplier))
        .to.be.revertedWithCustomError(contract, "InvalidStageTransition");

      // Distributor receives ids[0]
      await contract.connect(distributor).addDistributor(ids[0], sampleDistributor);

      // Cannot overwrite distributor record
      await expect(contract.connect(distributor).addDistributor(ids[0], sampleDistributor))
        .to.be.revertedWithCustomError(contract, "StageAlreadyRecorded");

      // Atomic batch containing one already-moved packet + one valid packet reverts ENTIRE tx
      await expect(contract.connect(distributor).distributorReceiveBatch(ids, sampleDistributor))
        .to.be.revertedWithCustomError(contract, "StageAlreadyRecorded");
      // Confirm ids[1] stayed at "processing" (full atomicity!)
      expect((await contract.getPacket(ids[1])).current_stage).to.equal("processing");

      // Progress ids[0] to shopkeeper
      await contract.connect(supplier).addSupplier(ids[0], sampleSupplier);
      await contract.connect(shopkeeper).addShopkeeper(ids[0], sampleShopkeeper);

      // Another shopkeeper cannot mark shop1's packet as sold
      await expect(contract.connect(otherShopkeeper).markPacketSold(ids[0], "shop2"))
        .to.be.revertedWithCustomError(contract, "ShopkeeperMismatch");
    });
  });
});
