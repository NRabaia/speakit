import { Router, type IRouter } from "express";
import healthRouter from "./health";
import readerRouter from "./reader";
import openaiRouter from "./openai";

const router: IRouter = Router();

router.use(healthRouter);
router.use(readerRouter);
router.use(openaiRouter);

export default router;
