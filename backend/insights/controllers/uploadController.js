// HTTP layer for file uploads
import * as uploads from "../services/uploadService.js";

// multipart form: files[] + account + platform + week (start) + end
export async function preview(req, res) {
  const { account, platform, week, end } = req.body || {};
  const result = await uploads.previewUpload({ files: req.files, account, platform, week, end });
  res.json(result);
}

// JSON: { account, platform: "LinkedIn", posts: [...] } from preview's postList
export async function savePosts(req, res) {
  const { account, platform, posts } = req.body || {};
  res.json(await uploads.savePosts({ account, platform, posts }));
}

export async function history(req, res) {
  res.json({ uploads: await uploads.recentUploads(req.query.limit) });
}
