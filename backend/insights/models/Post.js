// One post / reel / video of a connected account, with its latest numbers and one snapshot a day
// (the snapshots show how much a post grew in the last 7 days). LinkedIn posts come from Upload Data files.
import mongoose from "mongoose";
import { db } from "../db.js";

const numbers = {
  views: Number,
  reach: Number,
  likes: Number,
  comments: Number,
  shares: Number,
  saves: Number,
  clicks: Number,
  interactions: Number,
  watchTime: Number, // hours (YouTube)
  avgViewSeconds: Number, // average view duration (YouTube)
};

const postSchema = new mongoose.Schema(
  {
    account: { type: String, required: true, index: true },
    platform: { type: String, required: true, enum: ["Facebook", "Instagram", "YouTube", "LinkedIn"] },
    postId: { type: String, required: true },
    type: { type: String, default: "" }, // Reel, Post, Carousel, Story, Video, Short …
    caption: { type: String, default: "" },
    link: { type: String, default: "" },
    thumbnail: { type: String, default: "" },
    publishedAt: { type: Date, index: true },
    stats: numbers,
    history: [{ _id: false, day: String, views: Number, interactions: Number }], // one per day (India time), last 120 days
    fetchedAt: Date,
  },
  { timestamps: true }
);
postSchema.index({ platform: 1, postId: 1, account: 1 }, { unique: true });

export const Post = db.model("Post", postSchema);
