import express from "express";
import roomController from "../controllers/roomController.js";

const router = express.Router();

router.post("/room", roomController.createRoom);
router.get("/room/:id", roomController.getRoom);

export default router;
