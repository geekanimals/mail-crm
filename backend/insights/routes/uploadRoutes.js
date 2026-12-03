import { Router } from "express";
import * as c from "../controllers/uploadController.js";
import { uploadFiles } from "../middleware/upload.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const router = Router();

router.post("/preview", uploadFiles, asyncHandler(c.preview)); // read files, return numbers (nothing saved yet)
router.post("/posts", asyncHandler(c.savePosts)); // save the posts found in the files (LinkedIn) for the Posts page
router.get("/history", asyncHandler(c.history));

export default router;
