/** Jobs from the integrations area: connector health every 15 minutes and the outbound webhook outbox every minute. */
import { z } from "zod";
import { getDb } from "../../db/client";
import { purgeIntegrationLogs } from "../../connectors/log-bodies";
import { runHealthChecks } from "../../connectors/health";
import { processOutbox } from "../../webhooks/outbound";
import { defineJob } from "../registry";

export const connectorHealth = defineJob({
  name: "connectors.health",
  label: "Connector health",
  description:
    "Tests every switched-on connector and raises an alert when one breaks or a token is about to expire.",
  payload: z.object({}),
  schedule: { cron: "*/15 * * * *" },
  retryLimit: 1,
  expireInSeconds: 300,
  async handler() {
    return runHealthChecks(getDb());
  },
});

export const webhookOutbox = defineJob({
  name: "webhooks.outbox",
  label: "Outbound webhooks",
  description: "Delivers queued webhook events to subscribers, with signing, retries and backoff.",
  payload: z.object({}),
  schedule: { cron: "* * * * *" },
  retryLimit: 0,
  expireInSeconds: 120,
  async handler() {
    return processOutbox(getDb());
  },
});

export const integrationLogsPurge = defineJob({
  name: "connectors.logs-purge",
  label: "Empty old connector logs",
  description:
    "Daily: deletes connector call logs older than 30 days (MAGNET_INTEGRATION_LOG_DAYS). Capture connectors log status and size only.",
  payload: z.object({}),
  schedule: { cron: "40 3 * * *" },
  retryLimit: 0,
  expireInSeconds: 300,
  async handler() {
    return { deleted: await purgeIntegrationLogs(getDb()) };
  },
});
