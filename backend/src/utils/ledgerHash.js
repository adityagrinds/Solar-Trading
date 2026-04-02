import crypto from "crypto";

export const GENESIS_HASH = "GENESIS";

const getSealSecret = () => {
  const secret = process.env.LEDGER_SIGNING_SECRET || process.env.JWT_SECRET;
  return secret || "vidyut-dev-ledger-secret";
};

export const buildLedgerHash = ({
  buyerId,
  sellerId,
  listingId,
  energyKw,
  pricePerKw,
  amountTet,
  paymentId,
  idempotencyKey,
  prevHash,
  createdAt,
}) => {
  const payload = [
    buyerId,
    sellerId,
    listingId,
    energyKw,
    pricePerKw,
    amountTet,
    paymentId,
    idempotencyKey,
    prevHash,
    createdAt,
  ].join("|");

  return crypto.createHash("sha256").update(payload).digest("hex");
};

export const buildIntegritySeal = ({ currentHash, paymentId, createdAt }) => {
  const payload = `${currentHash}|${paymentId}|${new Date(createdAt).toISOString()}`;
  return crypto.createHmac("sha256", getSealSecret()).update(payload).digest("hex");
};

export const verifyIntegritySeal = ({ integritySeal, currentHash, paymentId, createdAt }) => {
  if (!integritySeal) return false;

  const expected = buildIntegritySeal({
    currentHash,
    paymentId,
    createdAt,
  });

  if (integritySeal.length !== expected.length) return false;

  return crypto.timingSafeEqual(Buffer.from(integritySeal), Buffer.from(expected));
};
