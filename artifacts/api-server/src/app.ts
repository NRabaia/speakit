import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";

const ALLOWED_ORIGINS = new Set<string>();
const allowedOriginEnv = process.env["SPEAKIT_ALLOWED_ORIGIN"];
const replitDevDomain = process.env["REPLIT_DEV_DOMAIN"];
const replitDeployDomain = process.env["REPLIT_DEPLOYMENT_DOMAIN"];
if (allowedOriginEnv) ALLOWED_ORIGINS.add(allowedOriginEnv);
if (replitDevDomain) ALLOWED_ORIGINS.add(`https://${replitDevDomain}`);
if (replitDeployDomain)
  ALLOWED_ORIGINS.add(`https://${replitDeployDomain}`);
if (process.env["NODE_ENV"] !== "production") {
  ALLOWED_ORIGINS.add("http://localhost:5173");
  ALLOWED_ORIGINS.add("http://localhost:8080");
}

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(
  cors({
    origin: (origin, cb) => {
      // No Origin header (e.g. curl, server-to-server, same-origin) — allow.
      if (!origin) return cb(null, true);
      if (ALLOWED_ORIGINS.has(origin)) return cb(null, true);
      return cb(null, false);
    },
    credentials: false,
    allowedHeaders: ["Content-Type", "X-Speakit-Client"],
  }),
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

export default app;
