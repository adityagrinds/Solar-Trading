import express from "express";
import mongoose from "mongoose";
import { randomUUID } from "crypto";
import { authRequired } from "../middleware/auth.js";
import { Listing } from "../models/Listing.js";
import { Transaction } from "../models/Transaction.js";
import { User } from "../models/User.js";
import { buildIntegritySeal, buildLedgerHash, GENESIS_HASH } from "../utils/ledgerHash.js";

const router = express.Router();
const CO2_PER_KWH = 0.82; // kg CO2 saved per kWh of solar vs coal grid
const LISTING_TTL_MINUTES = Math.max(5, Math.min(180, Number(process.env.LISTING_TTL_MINUTES || 20)));

const normalizeKw = (value) => Number(Number(value).toFixed(2));
const toTetCents = (value) => Math.round(Number(value) * 100);
const centsToTet = (value) => Number((value / 100).toFixed(2));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const withSession = (query, session) => (session ? query.session(session) : query);

const isTransactionUnsupportedError = (error) =>
  typeof error?.message === "string" &&
  /transaction numbers are only allowed on a replica set member|replica set/i.test(error.message);

const markExpiredListings = async (session) => {
  const options = session ? { session } : undefined;
  await Listing.updateMany(
    {
      status: { $in: ["live", "partial"] },
      expiresAt: { $lte: new Date() },
    },
    {
      $set: { status: "expired" },
    },
    options
  );
};

// Dynamic pricing formula: base + demand pressure
const computeDynamicPrice = async () => {
  await markExpiredListings();

  const [liveListings, recentTrades] = await Promise.all([
    Listing.countDocuments({ status: { $in: ["live", "partial"] } }),
    Transaction.countDocuments({
      createdAt: { $gte: new Date(Date.now() - 3600 * 1000) },
    }),
  ]);
  // Base 7 $TET, +1 per trade in last hour, max 15. Lower supply = higher price.
  const demandPressure = Math.min(recentTrades, 5);
  const supplyDiscount = Math.max(0, liveListings - 1) * 0.5;
  return Math.max(7, Math.min(15, 7 + demandPressure - supplyDiscount));
};

const settleTrade = async ({ listingId, requestedKw, paymentToken, buyerId, idempotencyKey, session }) => {
  const existingTx = await withSession(Transaction.findOne({ idempotencyKey }), session).lean();
  if (existingTx) {
    return { replayTx: existingTx };
  }

  await markExpiredListings(session);

  const listing = await withSession(
    Listing.findOne({
      _id: listingId,
      status: { $in: ["live", "partial"] },
      availableKw: { $gte: requestedKw },
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: new Date() } }],
    }),
    session
  );

  if (!listing) {
    throw new HttpError(409, "Listing unavailable");
  }

  const [seller, buyer] = await Promise.all([
    withSession(User.findById(listing.seller), session),
    withSession(User.findById(buyerId), session),
  ]);

  if (!seller || !buyer) {
    throw new HttpError(409, "Account missing");
  }

  if (seller._id.toString() === buyer._id.toString()) {
    throw new HttpError(400, "Cannot buy your own listing");
  }

  if (buyer.paymentToken !== paymentToken) {
    throw new HttpError(401, "Payment token verification failed");
  }

  const energyKw = normalizeKw(requestedKw);
  const availableKw = normalizeKw(listing.availableKw);

  if (energyKw <= 0 || availableKw <= 0) {
    throw new HttpError(409, "No energy available");
  }

  if (energyKw > availableKw) {
    throw new HttpError(409, "Requested energy exceeds current listing availability");
  }

  const amountTetCents = toTetCents(energyKw * listing.pricePerKw);
  const amountTet = centsToTet(amountTetCents);
  const buyerBalanceCents = toTetCents(buyer.walletBalance);

  if (buyerBalanceCents < amountTetCents) {
    throw new HttpError(400, "Insufficient wallet balance");
  }

  const sellerBalanceCents = toTetCents(seller.walletBalance);
  const co2SavedKg = Number((energyKw * CO2_PER_KWH).toFixed(3));

  buyer.walletBalance = centsToTet(buyerBalanceCents - amountTetCents);
  seller.walletBalance = centsToTet(sellerBalanceCents + amountTetCents);

  listing.availableKw = normalizeKw(listing.availableKw - energyKw);
  listing.status = listing.availableKw <= 0 ? "sold" : "partial";

  const paymentId = `PAY-${randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
  const latestTx = await withSession(Transaction.findOne().sort({ createdAt: -1 }), session).lean();
  const prevHash = latestTx?.currentHash || GENESIS_HASH;
  const createdAt = new Date().toISOString();

  const currentHash = buildLedgerHash({
    buyerId: buyer._id.toString(),
    sellerId: seller._id.toString(),
    listingId: listing._id.toString(),
    energyKw,
    pricePerKw: listing.pricePerKw,
    amountTet,
    paymentId,
    idempotencyKey,
    prevHash,
    createdAt,
  });

  const integritySeal = buildIntegritySeal({
    currentHash,
    paymentId,
    createdAt,
  });

  const [tx] = await Transaction.create(
    [
      {
        buyer: buyer._id,
        seller: seller._id,
        listing: listing._id,
        energyKw,
        pricePerKw: listing.pricePerKw,
        amountTet,
        co2SavedKg,
        paymentId,
        idempotencyKey,
        prevHash,
        currentHash,
        integritySeal,
        createdAt,
      },
    ],
    session ? { session } : undefined
  );

  await Promise.all([
    buyer.save(session ? { session } : undefined),
    seller.save(session ? { session } : undefined),
    listing.save(session ? { session } : undefined),
  ]);

  return {
    tx,
    amountTet,
    energyKw,
    co2SavedKg,
    buyer,
    seller,
    settlementMode: session ? "transactional" : "optimistic-locking",
  };
};

const settleTradeWithFallback = async (params) => {
  const session = await mongoose.startSession();
  try {
    let settled;
    await session.withTransaction(async () => {
      settled = await settleTrade({
        ...params,
        session,
      });
    });
    return settled;
  } catch (error) {
    if (isTransactionUnsupportedError(error)) {
      return settleTrade(params);
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

router.get("/wallet/me", authRequired, async (req, res) => {
  return res.json({
    user: {
      id: req.user._id,
      role: req.user.role,
      houseId: req.user.houseId,
      name: req.user.name,
      walletBalance: Number(req.user.walletBalance.toFixed(2)),
      paymentToken: req.user.role === "consumer" ? req.user.paymentToken : undefined,
    },
  });
});

router.get("/community/stats", authRequired, async (_req, res) => {
  try {
    await markExpiredListings();

    const [txns, activeProsumers, listings] = await Promise.all([
      Transaction.find().lean(),
      User.countDocuments({ role: "prosumer" }),
      Listing.find({ status: { $in: ["live", "partial"] } }).lean(),
    ]);

    const totalEnergyKwh = txns.reduce((s, t) => s + t.energyKw, 0);
    const totalCo2Kg = txns.reduce((s, t) => s + (t.co2SavedKg || t.energyKw * CO2_PER_KWH), 0);
    const totalAmountTet = txns.reduce((s, t) => s + t.amountTet, 0);
    const totalAvailableKw = listings.reduce((s, l) => s + l.availableKw, 0);

    // Grid price in India is approx Rs.8 per unit; TET trades save the difference
    const gridPricePerKwh = 8;
    const avgTetPrice = totalEnergyKwh > 0 ? totalAmountTet / totalEnergyKwh : 9;
    const gridSavingsRupees = Math.max(0, (gridPricePerKwh - avgTetPrice) * totalEnergyKwh * 0.15);

    // Leaderboard: top CO2 savers
    const userTotals = {};
    for (const t of txns) {
      const id = t.seller.toString();
      if (!userTotals[id]) userTotals[id] = { co2: 0, kw: 0 };
      userTotals[id].co2 += t.co2SavedKg || t.energyKw * CO2_PER_KWH;
      userTotals[id].kw += t.energyKw;
    }
    const sellerIds = Object.keys(userTotals);
    const sellers = await User.find({ _id: { $in: sellerIds } }, "houseId name walletBalance").lean();
    const leaderboard = sellers
      .map((s) => ({
        houseId: s.houseId,
        name: s.name,
        co2Kg: Number((userTotals[s._id.toString()]?.co2 || 0).toFixed(2)),
        kw: Number((userTotals[s._id.toString()]?.kw || 0).toFixed(2)),
      }))
      .sort((a, b) => b.co2Kg - a.co2Kg)
      .slice(0, 5);

    return res.json({
      totalEnergyKwh: Number(totalEnergyKwh.toFixed(2)),
      totalCo2Kg: Number(totalCo2Kg.toFixed(2)),
      treesEquivalent: Number((totalCo2Kg / 21).toFixed(1)),
      activeProsumers,
      totalTrades: txns.length,
      totalAvailableKw: Number(totalAvailableKw.toFixed(2)),
      gridSavingsRupees: Number(gridSavingsRupees.toFixed(0)),
      dynamicPrice: Number((await computeDynamicPrice()).toFixed(1)),
      leaderboard,
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch community stats" });
  }
});

router.post("/broadcast", authRequired, async (req, res) => {
  try {
    if (req.user.role !== "prosumer") {
      return res.status(403).json({ message: "Only prosumers can broadcast" });
    }

    const { surplusKw } = req.body;
    const safeSurplus = Number(surplusKw || 0);

    if (safeSurplus <= 0) {
      return res.status(400).json({ message: "Surplus must be positive" });
    }

    if (safeSurplus > 100) {
      return res.status(400).json({ message: "Surplus is above the allowed limit (100 kW)" });
    }

    const dynamicPrice = await computeDynamicPrice();
    const expiresAt = new Date(Date.now() + LISTING_TTL_MINUTES * 60 * 1000);

    const listing = await Listing.create({
      seller: req.user._id,
      availableKw: Number(safeSurplus.toFixed(2)),
      pricePerKw: dynamicPrice,
      expiresAt,
    });

    // Emit socket event if io is available
    const io = req.app.get("io");
    if (io) {
      io.emit("listing:new", {
        sellerId: req.user._id,
        availableKw: listing.availableKw,
        pricePerKw: dynamicPrice,
        expiresAt,
      });
    }

    return res.status(201).json({
      message: "Listing Live on Thore Network.",
      listing: {
        id: listing._id,
        availableKw: Number(listing.availableKw.toFixed(2)),
        pricePerKw: listing.pricePerKw,
        expiresAt: listing.expiresAt,
      },
      dynamicPrice,
      expiresAt,
    });
  } catch (error) {
    return res.status(500).json({ message: "Broadcast failed" });
  }
});

router.get("/listings", authRequired, async (_req, res) => {
  try {
    await markExpiredListings();

    const listings = await Listing.find({ status: { $in: ["live", "partial"] } })
      .populate("seller", "houseId name")
      .sort({ createdAt: -1 })
      .lean();

    const payload = listings.map((item) => {
      const expiryTime = item.expiresAt ? new Date(item.expiresAt).getTime() : null;
      return {
        id: item._id,
        sellerId: item.seller._id,
        sellerHouse: `House #${item.seller.houseId}`,
        sellerName: item.seller.name,
        availableKw: Number(item.availableKw.toFixed(2)),
        pricePerKw: item.pricePerKw,
        co2IfBought: Number((item.availableKw * CO2_PER_KWH).toFixed(2)),
        expiresAt: item.expiresAt,
        secondsToExpiry:
          expiryTime === null ? null : Math.max(0, Math.floor((expiryTime - Date.now()) / 1000)),
      };
    });

    return res.json({ listings: payload });
  } catch (error) {
    return res.status(500).json({ message: "Unable to fetch listings" });
  }
});

router.delete("/listings/:id", authRequired, async (req, res) => {
  try {
    if (req.user.role !== "prosumer") {
      return res.status(403).json({ message: "Only prosumers can remove listings" });
    }

    const listing = await Listing.findById(req.params.id);
    if (!listing) {
      return res.status(404).json({ message: "Listing not found" });
    }

    if (listing.seller.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: "Cannot remove another seller listing" });
    }

    if (listing.status === "sold") {
      return res.status(400).json({ message: "Sold listing cannot be deleted" });
    }

    await listing.deleteOne();
    return res.json({ message: "Listing removed" });
  } catch (error) {
    return res.status(500).json({ message: "Unable to delete listing" });
  }
});

router.post("/trade", authRequired, async (req, res) => {
  if (req.user.role !== "consumer") {
    return res.status(403).json({ message: "Only consumers can buy energy" });
  }

  try {
    const { listingId, requestedKw, paymentToken } = req.body;
    const idempotencyKey = String(req.headers["x-idempotency-key"] || "").trim();
    const kwRaw = Number(requestedKw);

    if (!listingId || !mongoose.Types.ObjectId.isValid(listingId)) {
      return res.status(400).json({ message: "Valid listingId is required" });
    }

    if (!Number.isFinite(kwRaw) || kwRaw <= 0) {
      return res.status(400).json({ message: "requestedKw must be a positive number" });
    }

    const kw = normalizeKw(kwRaw);
    if (kw < 0.01) {
      return res.status(400).json({ message: "requestedKw is below the minimum tradable amount" });
    }

    if (!/^[a-zA-Z0-9._:-]{12,128}$/.test(idempotencyKey)) {
      return res.status(400).json({ message: "Valid x-idempotency-key header is required" });
    }

    const paymentTokenStr = String(paymentToken || "").trim();
    if (!/^\d{6}$/.test(paymentTokenStr)) {
      return res.status(400).json({ message: "Valid 6-digit payment token is required" });
    }

    let settlement;

    try {
      settlement = await settleTradeWithFallback({
        listingId,
        requestedKw: kw,
        paymentToken: paymentTokenStr,
        buyerId: req.user._id,
        idempotencyKey,
      });
    } catch (error) {
      if (error?.code === 11000) {
        const replayTx = await Transaction.findOne({ idempotencyKey }).lean();
        if (replayTx) {
          settlement = { replayTx };
        }
      }

      if (!settlement) {
        if (error instanceof HttpError) {
          return res.status(error.status).json({ message: error.message });
        }

        console.error("Trade failed", error);
        return res.status(500).json({ message: "Trade failed" });
      }
    }

    if (settlement.replayTx) {
      const replayTx = settlement.replayTx;
      return res.json({
        message: "Settlement already processed",
        transactionId: replayTx._id,
        deductedTet: Number(replayTx.amountTet.toFixed(2)),
        energyKw: Number(replayTx.energyKw.toFixed(2)),
        co2SavedKg: Number((replayTx.co2SavedKg || replayTx.energyKw * CO2_PER_KWH).toFixed(3)),
        paymentId: replayTx.paymentId,
        currentHash: replayTx.currentHash,
        integritySeal: replayTx.integritySeal,
        idempotentReplay: true,
      });
    }

    const { tx, amountTet, energyKw, co2SavedKg, buyer, seller, settlementMode } = settlement;

    // Emit real-time event
    const io = req.app.get("io");
    if (io) {
      io.emit("trade:settled", {
        paymentId: tx.paymentId,
        energyKw,
        co2SavedKg,
        amountTet,
        buyerHouseId: buyer.houseId,
        sellerHouseId: seller.houseId,
      });
    }

    return res.json({
      message: "Settlement complete",
      transactionId: tx._id,
      deductedTet: amountTet,
      energyKw,
      co2SavedKg,
      paymentId: tx.paymentId,
      currentHash: tx.currentHash,
      integritySeal: tx.integritySeal,
      settlementMode,
      newBuyerBalance: Number(buyer.walletBalance.toFixed(2)),
      newSellerBalance: Number(seller.walletBalance.toFixed(2)),
    });
  } catch (error) {
    if (error instanceof HttpError) {
      return res.status(error.status).json({ message: error.message });
    }

    console.error("Trade failed", error);
    return res.status(500).json({ message: "Trade failed" });
  }
});

export default router;
