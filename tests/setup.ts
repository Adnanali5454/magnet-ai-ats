import { randomBytes } from "node:crypto";

// Tests never use the developer's .env secrets: fixed throwaway values.
process.env.NODE_ENV = "test";
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.SESSION_SECRET = randomBytes(32).toString("base64");
process.env.MAGNET_DEV_LOGIN = "on";
delete process.env.APP_ENCRYPTION_KEYS_PREVIOUS;
