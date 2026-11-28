'use strict';

// All settings come from environment variables. See .env.example for the full list.

function required(name, env) {
  const v = env[name];
  if (!v || !String(v).trim()) throw new Error(`Missing required setting ${name}`);
  return String(v).trim();
}

function bool(v, dflt) {
  if (v === undefined || v === '') return dflt;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

function list(v) {
  return String(v || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function loadConfig(env = process.env) {
  const dataKeys = {};
  // DATA_KEY_<n> holds a base64 32-byte key; DATA_KEY_CURRENT names the one used for new data.
  for (const [k, v] of Object.entries(env)) {
    const m = /^DATA_KEY_(\d+)$/.exec(k);
    if (m && v) {
      const buf = Buffer.from(v, 'base64');
      if (buf.length !== 32) throw new Error(`${k} must be 32 bytes, base64-encoded`);
      dataKeys[m[1]] = buf;
    }
  }
  const currentKeyId = required('DATA_KEY_CURRENT', env);
  if (!dataKeys[currentKeyId]) throw new Error(`DATA_KEY_${currentKeyId} is not set`);

  const sessionSecret = required('SESSION_SECRET', env);
  if (sessionSecret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');

  const webhookSecret = required('GHL_WEBHOOK_SECRET', env);
  if (webhookSecret.length < 32) throw new Error('GHL_WEBHOOK_SECRET must be at least 32 characters');

  return {
    port: Number(env.PORT || 3000),
    baseUrl: required('BASE_URL', env).replace(/\/$/, ''),
    databaseUrl: required('DATABASE_URL', env),
    sessionSecret,
    dataKeys,
    currentKeyId,
    secureCookies: bool(env.SECURE_COOKIES, true),
    trustProxy: bool(env.TRUST_PROXY, true),
    idleMinutes: Number(env.SESSION_IDLE_MINUTES || 15),
    absoluteHours: Number(env.SESSION_MAX_HOURS || 8),
    maxUploadMb: Number(env.MAX_UPLOAD_MB || 15),
    ghl: {
      // Shared Secret of the private Marketplace app, used to decrypt the user data GHL
      // sends to custom pages. Leave empty to turn off the GHL menu sign-on.
      ssoKey: env.GHL_SSO_KEY || '',
      // The Client Services sub-account (location) ID. Launches from any other
      // sub-account are refused.
      locationId: env.GHL_LOCATION_ID || '',
      webhookSecret,
      frameAncestors: list(env.GHL_FRAME_ANCESTORS || 'https://app.gohighlevel.com https://*.gohighlevel.com https://*.leadconnectorhq.com'),
      // When true, people can only sign in after opening the app from the GHL menu.
      requireLaunch: bool(env.REQUIRE_GHL_LAUNCH, false),
    },
    // Optional URL (for example a GHL inbound webhook) told about emergency access.
    alertWebhookUrl: env.ALERT_WEBHOOK_URL || '',
    emergencyAccessHours: Number(env.EMERGENCY_ACCESS_HOURS || 24),
  };
}

module.exports = { loadConfig };
