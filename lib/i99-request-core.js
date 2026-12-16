/**
 * 99 Tech (i99.sa) — Shared Server-Side Validation, Anti-Abuse, Idempotency & Mail Delivery Core
 * Reuses existing i99.sa Web3Forms delivery bridge (-> info@i99.sa) with strict Fail-Closed guarantees.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const WEB3FORMS_ENDPOINT = "https://api.web3forms.com/submit";
const DEFAULT_WEB3FORMS_KEY = "928f6b69-1a8e-4438-baaa-460f5fc70074";
const DEFAULT_TO_EMAIL = "info@i99.sa";
const MAX_BODY_BYTES = 8192;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_PER_IP = 8;
const DEDUP_WINDOW_MS = 30 * 60 * 1000;

const RESERVED_HOSTS = new Set(["localhost", "localhost.localdomain", "example.invalid"]);
const RESERVED_TLDS = new Set(["local", "localhost", "internal", "invalid", "lan", "home", "corp"]);

const ipRateLog = new Map();
const idempotencyStore = new Map();
const fingerprintStore = new Map();

const hashSalted = (val) => {
    const salt = process.env.I99_HASH_SALT || "i99-tech-commerce-v3";
    return crypto.createHash("sha256").update(`${salt}|${String(val || "")}`).digest("hex").slice(0, 24);
};

const normalizeDomain = (raw) => {
    let v = String(raw || "").trim().toLowerCase();
    v = v.replace(/^https?:\/\//, "");
    v = v.split("/")[0].split("?")[0].split("#")[0];
    v = v.replace(/^www\./, "").replace(/\.+$/, "");
    return v;
};

const isValidDomain = (raw) => {
    const d = normalizeDomain(raw);
    if (!d || d.length < 4 || d.length > 253) return false;
    if (d.includes("..") || d.includes(":") || /\s/.test(d)) return false;
    // Reject pure IPv4 / numeric-only hosts such as "1.2" or "192.168.1.1"
    if (/^\d+(?:\.\d+)+$/.test(d)) return false;
    if (RESERVED_HOSTS.has(d)) return false;

    const labels = d.split(".");
    if (labels.length < 2) return false;

    for (const label of labels) {
        if (!label || label.length > 63) return false;
        if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return false;
    }

    const tld = labels[labels.length - 1];
    if (RESERVED_TLDS.has(tld)) return false;
    const validAlphaTld = /^[a-z]{2,24}$/.test(tld);
    const validPunycodeTld = /^xn--[a-z0-9-]{2,59}$/.test(tld) && !tld.endsWith("-");
    return validAlphaTld || validPunycodeTld;
};

const isValidEmail = (raw) => {
    const e = String(raw || "").trim().toLowerCase();
    if (!e || e.length < 6 || e.length > 160 || /\s/.test(e)) return false;
    const parts = e.split("@");
    if (parts.length !== 2) return false;
    const [local, dom] = parts;
    if (!local || local.length > 64) return false;
    if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
    if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false;
    return isValidDomain(dom);
};

const sanitizeText = (raw, maxLen = 120) => {
    return String(raw || "")
        .replace(/[\u0000-\u001F\u007F<>]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
};

const sanitizePhone = (raw) => {
    const cleaned = String(raw || "").trim().replace(/[^\d+\-\s()]/g, "").slice(0, 28);
    if (!cleaned) return "";
    const digits = cleaned.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 16) return null;
    return cleaned;
};

const getClientIp = (req) => {
    const xff = req.headers && (req.headers["x-forwarded-for"] || req.headers["x-real-ip"]);
    if (xff) return String(xff).split(",")[0].trim();
    return (req.socket && req.socket.remoteAddress) || "unknown";
};

const checkRateLimit = (ipHash, bucket = "default", now = Date.now()) => {
    const key = `${bucket}:${ipHash}`;
    const arr = (ipRateLog.get(key) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
    if (arr.length >= RATE_MAX_PER_IP) {
        ipRateLog.set(key, arr);
        const oldest = arr[0];
        return {
            allowed: false,
            retryAfterSec: Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - oldest)) / 1000))
        };
    }
    arr.push(now);
    ipRateLog.set(key, arr);
    return { allowed: true, retryAfterSec: 0 };
};

const cleanupDedupMaps = (now = Date.now()) => {
    for (const [k, v] of idempotencyStore.entries()) {
        if (now - v.ts > DEDUP_WINDOW_MS) idempotencyStore.delete(k);
    }
    for (const [k, v] of fingerprintStore.entries()) {
        if (now - v.ts > DEDUP_WINDOW_MS) fingerprintStore.delete(k);
    }
};

const loadLedgerDuplicates = (ledgerPath, idemKey, fingerprint, now) => {
    try {
        if (!ledgerPath || !fs.existsSync(ledgerPath)) return null;
        const lines = fs.readFileSync(ledgerPath, "utf8").trim().split("\n");
        for (let i = lines.length - 1; i >= 0; i--) {
            if (!lines[i]) continue;
            const rec = JSON.parse(lines[i]);
            const ts = Date.parse(rec.server_timestamp_utc || "") || 0;
            if (ts && now - ts > DEDUP_WINDOW_MS) break;
            if ((idemKey && rec._idem_key === idemKey) || (fingerprint && rec._fingerprint === fingerprint)) {
                return rec._cached_response || rec;
            }
        }
    } catch (_) {}
    return null;
};

const checkDuplicate = (idemKey, fingerprint, now = Date.now(), ledgerName = null) => {
    cleanupDedupMaps(now);
    if (idemKey && idempotencyStore.has(idemKey)) {
        return idempotencyStore.get(idemKey).response;
    }
    if (fingerprint && fingerprintStore.has(fingerprint)) {
        return fingerprintStore.get(fingerprint).response;
    }
    if (ledgerName) {
        const ledgerPath = process.env.I99_ORDER_LEDGER_PATH || path.join("/tmp", ledgerName);
        const persisted = loadLedgerDuplicates(ledgerPath, idemKey, fingerprint, now);
        if (persisted) {
            rememberSubmission(idemKey, fingerprint, persisted, now);
            return persisted;
        }
    }
    return null;
};

const rememberSubmission = (idemKey, fingerprint, response, now = Date.now()) => {
    if (idemKey) idempotencyStore.set(idemKey, { ts: now, response });
    if (fingerprint) fingerprintStore.set(fingerprint, { ts: now, response });
};

const parseRequestBody = async (req) => {
    const contentType = String((req.headers && req.headers["content-type"]) || "").toLowerCase();

    if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
        const approxSize = Buffer.byteLength(JSON.stringify(req.body), "utf8");
        if (approxSize > MAX_BODY_BYTES) throw Object.assign(new Error("PAYLOAD_TOO_LARGE"), { statusCode: 413 });
        return { data: req.body, isFormPost: contentType.includes("application/x-www-form-urlencoded") };
    }

    let raw = "";
    if (typeof req.body === "string") {
        raw = req.body;
    } else if (Buffer.isBuffer(req.body)) {
        raw = req.body.toString("utf8");
    } else {
        raw = await new Promise((resolve, reject) => {
            let acc = "";
            let bytes = 0;
            req.on("data", (chunk) => {
                bytes += chunk.length;
                if (bytes > MAX_BODY_BYTES) {
                    reject(Object.assign(new Error("PAYLOAD_TOO_LARGE"), { statusCode: 413 }));
                    return;
                }
                acc += chunk.toString("utf8");
            });
            req.on("end", () => resolve(acc));
            req.on("error", reject);
        });
    }

    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
        throw Object.assign(new Error("PAYLOAD_TOO_LARGE"), { statusCode: 413 });
    }

    if (contentType.includes("application/x-www-form-urlencoded")) {
        const params = new URLSearchParams(raw);
        const obj = {};
        for (const [k, v] of params.entries()) obj[k] = v;
        return { data: obj, isFormPost: true };
    }

    try {
        return { data: JSON.parse(raw || "{}"), isFormPost: false };
    } catch (_) {
        throw Object.assign(new Error("INVALID_JSON"), { statusCode: 400 });
    }
};

const persistRecord = async (record, defaultLedgerName) => {
    // 1. Optional durable KV/Upstash REST store (survives serverless cold starts)
    const kvUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
    const kvToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
    if (kvUrl && kvToken) {
        const key = `i99:${defaultLedgerName}:${record.order_id || record.request_id || Date.now()}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        try {
            const resp = await fetch(`${kvUrl.replace(/\/$/, "")}/set/${encodeURIComponent(key)}`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${kvToken}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify(record),
                signal: controller.signal
            });
            if (!resp.ok) throw new Error(`KV_STORE_HTTP_${resp.status}`);
            return { persisted: true, mode: "kv_durable" };
        } finally {
            clearTimeout(timer);
        }
    }

    // 2. Optional external durable webhook store
    const externalStoreUrl = process.env.I99_ORDER_STORE_URL;
    if (externalStoreUrl) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        try {
            const resp = await fetch(externalStoreUrl, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(process.env.I99_ORDER_STORE_TOKEN
                        ? { Authorization: `Bearer ${process.env.I99_ORDER_STORE_TOKEN}` }
                        : {})
                },
                body: JSON.stringify(record),
                signal: controller.signal
            });
            if (!resp.ok) {
                throw new Error(`EXTERNAL_STORE_HTTP_${resp.status}`);
            }
            return { persisted: true, mode: "external_durable" };
        } finally {
            clearTimeout(timer);
        }
    }

    // 3. Local / instance append-only JSONL ledger (strict 0600 permissions)
    const ledgerPath = process.env.I99_ORDER_LEDGER_PATH || path.join("/tmp", defaultLedgerName);
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    fs.appendFileSync(ledgerPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
    return { persisted: true, mode: "instance_ledger" };
};

/**
 * Delivers structured inquiry/order notification to info@i99.sa (Fail-Closed):
 * Priority 1: Resend API (RESEND_API_KEY — native server-to-server, zero Cloudflare 403, free tier 3,000/mo).
 * Priority 2: Custom server webhook (I99_MAIL_WEBHOOK_URL).
 * Priority 3: Server-validated Web3Forms payload for Fail-Closed browser dispatch (avoids server-side Cloudflare 403).
 */
const prepareOrDeliverMail = async ({ subject, fromName, replyTo, fields }) => {
    const accessKey = process.env.WEB3FORMS_ACCESS_KEY || DEFAULT_WEB3FORMS_KEY;
    const mailPayload = Object.assign(
        {
            access_key: accessKey,
            subject,
            from_name: fromName || "99 Tech Commerce (i99.sa)",
            replyto: replyTo
        },
        fields
    );

    if (process.env.I99_MAIL_DRY_RUN === "1") {
        return {
            serverDelivered: true,
            channel: "dry_run_test",
            clientDispatch: null
        };
    }

    // Priority 1: Resend API (recommended zero-cost production server-to-server mail)
    const resendKey = String(process.env.RESEND_API_KEY || "").trim();
    if (resendKey) {
        const toEmail = String(process.env.I99_MAIL_TO || DEFAULT_TO_EMAIL).trim();
        const fromEmail = String(process.env.RESEND_FROM_EMAIL || "99 Tech Commerce <onboarding@resend.dev>").trim();
        const textLines = Object.entries(fields || {}).map(([k, v]) => `${k}: ${v}`);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        try {
            const resp = await fetch(RESEND_ENDPOINT, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${resendKey}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    from: fromEmail,
                    to: [toEmail],
                    reply_to: replyTo,
                    subject,
                    text: textLines.join("\n")
                }),
                signal: controller.signal
            });
            if (!resp.ok) {
                let errDetail = "";
                try {
                    const errJson = await resp.json();
                    errDetail = `${errJson.name || "resend_err"}: ${String(errJson.message || "").slice(0, 180)}`;
                } catch (_) {}
                console.error("[i99-mail] resend_error", { status: resp.status, detail: errDetail });
                throw Object.assign(new Error(`RESEND_HTTP_${resp.status}`), { code: "MAIL_DELIVERY_FAILED" });
            }
            const resJson = await resp.json().catch(() => ({}));
            return {
                serverDelivered: true,
                channel: "resend_server_api",
                providerMessageId: resJson.id || null,
                clientDispatch: null
            };
        } finally {
            clearTimeout(timer);
        }
    }

    // Priority 2: Dedicated server webhook
    const serverWebhookUrl = process.env.I99_MAIL_WEBHOOK_URL;
    if (serverWebhookUrl) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        try {
            const resp = await fetch(serverWebhookUrl, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                    ...(process.env.I99_MAIL_WEBHOOK_TOKEN
                        ? { Authorization: `Bearer ${process.env.I99_MAIL_WEBHOOK_TOKEN}` }
                        : {})
                },
                body: JSON.stringify(mailPayload),
                signal: controller.signal
            });
            if (!resp.ok) {
                throw Object.assign(new Error(`WEBHOOK_HTTP_${resp.status}`), { code: "MAIL_DELIVERY_FAILED" });
            }
            return {
                serverDelivered: true,
                channel: "server_webhook",
                clientDispatch: null
            };
        } finally {
            clearTimeout(timer);
        }
    }

    // Priority 3: Fail-Closed browser Web3Forms dispatch (blocked only if browser fetch fails)
    return {
        serverDelivered: false,
        channel: "browser_web3forms_confirmed",
        clientDispatch: {
            endpoint: WEB3FORMS_ENDPOINT,
            payload: mailPayload
        }
    };
};

const renderNoJsHtml = (lang, ok, title, body, backPath) => {
    const isEn = lang === "en";
    const dir = isEn ? "ltr" : "rtl";
    const backLabel = isEn ? "Return to 99 Tech Solutions" : "العودة إلى صفحة المنتجات";
    return `<!DOCTYPE html>
<html lang="${isEn ? "en" : "ar"}" dir="${dir}">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} | 99 Tech</title>
<style>body{background:#06030A;color:#FAF8FF;font-family:system-ui,-apple-system,sans-serif;padding:40px 20px;line-height:1.7}.box{max-width:560px;margin:0 auto;padding:28px;border-radius:16px;border:1px solid ${ok ? "rgba(74,222,128,.35)" : "rgba(248,113,113,.35)"};background:rgba(255,255,255,.04)}h1{margin:0 0 12px;font-size:22px;color:${ok ? "#86EFAC" : "#FCA5A5"}}a{color:#DFC492}</style>
</head>
<body><div class="box"><h1>${title}</h1><p>${body}</p><p><a href="${backPath}">${backLabel}</a></p></div></body>
</html>`;
};

const resetStateForTests = () => {
    ipRateLog.clear();
    idempotencyStore.clear();
    fingerprintStore.clear();
};

module.exports = {
    MAX_BODY_BYTES,
    hashSalted,
    normalizeDomain,
    isValidDomain,
    isValidEmail,
    sanitizeText,
    sanitizePhone,
    getClientIp,
    checkRateLimit,
    checkDuplicate,
    rememberSubmission,
    parseRequestBody,
    persistRecord,
    prepareOrDeliverMail,
    renderNoJsHtml,
    resetStateForTests
};
