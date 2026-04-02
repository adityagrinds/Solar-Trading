import mongoose from "mongoose";

const listingSchema = new mongoose.Schema(
  {
    seller: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    availableKw: { type: Number, required: true },
    pricePerKw: { type: Number, required: true },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 20 * 60 * 1000),
      index: true,
    },
    status: {
      type: String,
      enum: ["live", "partial", "sold", "expired"],
      default: "live",
    },
  },
  { timestamps: true }
);

export const Listing = mongoose.model("Listing", listingSchema);
