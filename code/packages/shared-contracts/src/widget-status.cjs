"use strict";
const STATUSES = Object.freeze(["synced", "syncing", "attention", "error", "paused", "not_synced", "not_configured", "unavailable"]);
const KEYS = ["schemaVersion", "status", "projectCount", "lastSuccessfulSyncAt", "generatedAt", "validUntil", "applicationState"];
function timestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function validateWidgetSnapshot(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).length !== KEYS.length || KEYS.some(key => !Object.hasOwn(value, key))
    || value.schemaVersion !== 1 || !STATUSES.includes(value.status)
    || !(value.projectCount === null || Number.isSafeInteger(value.projectCount) && value.projectCount >= 0)
    || !["running", "closed"].includes(value.applicationState)
    || !timestamp(value.generatedAt) || !timestamp(value.validUntil)
    || Date.parse(value.validUntil) - Date.parse(value.generatedAt) !== 300_000
    || !(value.lastSuccessfulSyncAt === null || timestamp(value.lastSuccessfulSyncAt)
      && value.lastSuccessfulSyncAt <= value.generatedAt)
    || value.status === "synced" && (!value.projectCount || !value.lastSuccessfulSyncAt)
    || value.status === "not_configured" && (value.projectCount !== 0 || value.lastSuccessfulSyncAt !== null)
    || value.projectCount === 0 && value.lastSuccessfulSyncAt !== null
    || value.projectCount === null && (value.status !== "unavailable" || value.lastSuccessfulSyncAt !== null)
    || value.applicationState === "closed" && value.status === "syncing") throw new Error("Invalid widget snapshot.");
  return value;
}
module.exports = { STATUSES, timestamp, validateWidgetSnapshot };
