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

const escapeHtml = (val) =>
    String(val == null ? "" : val)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

const FIELD_LABELS_AR = {
    request_id: "الرقم المرجعي",
    order_id: "رقم طلب الاشتراك",
    service: "الخدمة المطلوبة",
    package: "الباقة المطلوبة",
    name: "الاسم الكامل",
    company_name: "الشركة / الجهة",
    email: "البريد الإلكتروني",
    phone: "رقم التواصل",
    website: "الموقع الإلكتروني",
    domain: "الدومين المستهدف",
    coupon_or_invoice: "كود الخصم أو مرجع الفاتورة",
    city_branches: "المدينة والفروع",
    core_services: "الخدمات / المنتجات الأساسية",
    search_languages: "لغات بحث العملاء",
    competitors: "أبرز المنافسين",
    gbp_and_social: "ملف Google وحسابات التواصل",
    past_seo: "الجهود السابقة للظهور الرقمي",
    press_and_mentions: "الذكر الخارجي والأخبار الصحفية",
    awards_and_partners: "الشهادات والجوائز والشركاء",
    negative_coverage: "ملاحظات أو أخبار حساسة",
    decision_maker: "صاحب القرار",
    assets_url: "رابط الشعار والملف التعريفي",
    analytics_access: "صلاحيات القياس والربط",
    message: "نبذة / ملاحظات العميل",
    language: "لغة الصفحة",
    submitted_at_utc: "وقت الاستلام (UTC)",
    terms_version: "إصدار الشروط الموافق عليها",
    terms_sha256: "بصمة الشروط (SHA-256)",
    consent_proof_hash: "بصمة إثبات الموافقة (SHA-256)",
    terms_accepted: "حالة الموافقة على الشروط",
    payment_status: "حالة السداد",
    vie_import_json: "كود الاستيراد المباشر إلى لوحة 99-VIE"
};

const FIELD_LABELS_EN = {
    request_id: "Reference ID",
    order_id: "Subscription Order ID",
    service: "Requested Service",
    package: "Selected Package",
    name: "Full Name",
    company_name: "Company / Organization",
    email: "Work Email",
    phone: "Phone Number",
    website: "Website",
    domain: "Target Domain",
    coupon_or_invoice: "Coupon / Invoice Reference",
    city_branches: "City & Branches",
    core_services: "Core Services / Products",
    search_languages: "Customer Search Languages",
    competitors: "Primary Competitors",
    gbp_and_social: "Google Profile & Social Links",
    past_seo: "Prior Digital Visibility Work",
    press_and_mentions: "External Press & Mentions",
    awards_and_partners: "Awards & Partners",
    negative_coverage: "Sensitive Coverage Notes",
    decision_maker: "Decision Maker",
    assets_url: "Brand Assets URL",
    analytics_access: "Analytics Access Status",
    message: "Client Notes",
    language: "Page Language",
    submitted_at_utc: "Received At (UTC)",
    terms_version: "Accepted Terms Version",
    terms_sha256: "Terms Hash (SHA-256)",
    consent_proof_hash: "Consent Proof Hash (SHA-256)",
    terms_accepted: "Terms Consent Status",
    payment_status: "Payment Status",
    vie_import_json: "99-VIE 1-Click Import JSON"
};

const renderBrandedEmailHtml = ({ subject, replyTo, fields, lang }) => {
    const f = fields || {};
    const isEn = String(lang || f.language || "ar").toLowerCase().startsWith("en");
    const labels = isEn ? FIELD_LABELS_EN : FIELD_LABELS_AR;
    const refId = f.request_id || f.order_id || "99-INQ";
    const isAnnual = Boolean(f.order_id);
    const isOnboarding = String(refId).startsWith("ONB99-");

    const badgeText = isEn
        ? (isOnboarding ? "Post-Payment Client Onboarding" : isAnnual ? "Verified Annual Radar Subscription" : "New Commercial Service Request")
        : (isOnboarding ? "ملف بدء خدمة عميل بعد السداد" : isAnnual ? "طلب اشتراك رادار سنوي موثّق" : "طلب خدمة تجاري جديد");
    const headline = isEn
        ? (isOnboarding ? "Client Onboarding Dossier Received" : isAnnual ? "Annual Subscription Request Details" : "Incoming Commercial Request")
        : (isOnboarding ? "بيانات بدء تنفيذ الخدمة للعميل" : isAnnual ? "تفاصيل طلب الاشتراك السنوي" : "تفاصيل الطلب التجاري الوارد");
    const refPrefix = isEn ? "Official Reference:" : "المرجع الرسمي:";
    const clientName = f.name || f.company_name || (isEn ? "99 Client" : "عميل 99");
    const dir = isEn ? "ltr" : "rtl";
    const alignStart = isEn ? "left" : "right";
    const alignEnd = isEn ? "right" : "left";
    const fontFamily = isEn
        ? "'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif"
        : "'IBM Plex Sans Arabic',Tahoma,Arial,sans-serif";

    const rowsHtml = Object.entries(f)
        .map(([k, v]) => {
            const label = labels[k] || k;
            const rawVal = String(v == null || v === "" ? "—" : v);
            let displayVal = escapeHtml(rawVal);
            const isMono = ["request_id", "order_id", "email", "phone", "website", "domain", "submitted_at_utc", "terms_version", "terms_sha256", "consent_proof_hash", "coupon_or_invoice", "assets_url", "vie_import_json", "language"].includes(k);
            if (k === "email" && rawVal.includes("@")) {
                displayVal = `<a href="mailto:${escapeHtml(rawVal)}" style="color:#33075F;text-decoration:none;font-weight:600;">${escapeHtml(rawVal)}</a>`;
            } else if ((k === "website" || k === "domain" || k === "assets_url") && rawVal !== "—") {
                const href = /^https?:\/\//i.test(rawVal) ? rawVal : `https://${rawVal}`;
                displayVal = `<a href="${escapeHtml(href)}" target="_blank" style="color:#33075F;text-decoration:none;font-weight:600;">${escapeHtml(rawVal)}</a>`;
            } else if (k === "phone" && rawVal !== "—") {
                displayVal = `<a href="tel:${escapeHtml(rawVal.replace(/\s+/g, ""))}" style="color:#33075F;text-decoration:none;font-weight:600;">${escapeHtml(rawVal)}</a>`;
            } else if (k === "vie_import_json" && rawVal !== "—") {
                displayVal = `<div dir="ltr" style="background:#F6F2FB;border:1px solid #E2D8F2;border-radius:8px;padding:10px 12px;font-family:'IBM Plex Mono',Menlo,Consolas,monospace;font-size:11px;line-height:1.5;color:#2E1650;word-break:break-all;user-select:all;">${escapeHtml(rawVal)}</div>`;
            }
            const valStyle = isMono
                ? ` dir="ltr" style="text-align:${alignStart};unicode-bidi:embed;font-family:'IBM Plex Mono',Menlo,Consolas,monospace;font-size:13px;color:#1D1429;padding:12px 14px;border-bottom:1px solid #EFEAF6;word-break:break-word;"`
                : ` style="text-align:${alignStart};font-size:14px;color:#1D1429;padding:12px 14px;border-bottom:1px solid #EFEAF6;line-height:1.7;word-break:break-word;"`;
            return `<tr>
              <td width="34%" valign="top" style="text-align:${alignStart};font-size:13px;font-weight:700;color:#5B4B72;padding:12px 14px;border-bottom:1px solid #EFEAF6;background:#FAF8FD;">${escapeHtml(label)}</td>
              <td width="66%" valign="top"${valStyle}>${displayVal}</td>
            </tr>`;
        })
        .join("\n");

    const replyHref = replyTo ? `mailto:${encodeURIComponent(replyTo)}?subject=${encodeURIComponent(`Re: ${subject}`)}` : "mailto:info@i99.sa";
    const replyBtnText = isEn ? `Reply directly to ${clientName} →` : `الرد مباشرة على ${clientName} ←`;
    const productsUrl = isEn ? "https://www.i99.sa/tech/products/en/" : "https://www.i99.sa/tech/products/";
    const productsBtnText = isEn ? "Open Solutions Page" : "فتح صفحة المنتجات";
    const sigBorder = isEn ? "border-left:3px solid #33075F;padding-left:14px;" : "border-right:3px solid #33075F;padding-right:14px;";
    const sigTitle = isEn
        ? `99 Media &amp; Tech <span style="color:#B08D57;font-weight:600;font-size:12.5px;">· 99 للإعلام والتقنية</span>`
        : `99 للإعلام والتقنية <span style="color:#B08D57;font-weight:600;font-size:12.5px;" dir="ltr">· 99 Media &amp; Tech</span>`;
    const sigSub = isEn
        ? `Official Commercial Requests Gateway — Jeddah, Saudi Arabia (Est. 2016)<br><a href="https://www.i99.sa/" style="color:#33075F;text-decoration:none;font-weight:600;">www.i99.sa</a> &nbsp;·&nbsp; <a href="mailto:info@i99.sa" style="color:#33075F;text-decoration:none;">info@i99.sa</a> &nbsp;·&nbsp; <span style="color:#5B4B72;">+966 56 611 1617</span>`
        : `منظومة الطلبات التجارية الرسمية — جدة، المملكة العربية السعودية (تأسست 2016)<br><a href="https://www.i99.sa/" style="color:#33075F;text-decoration:none;font-weight:600;" dir="ltr">www.i99.sa</a> &nbsp;·&nbsp; <a href="mailto:info@i99.sa" style="color:#33075F;text-decoration:none;" dir="ltr">info@i99.sa</a> &nbsp;·&nbsp; <span dir="ltr" style="color:#5B4B72;">+966 56 611 1617</span>`;
    const footNote = isEn
        ? `Sent automatically via the verified i99.sa commercial requests gateway powered by Resend (no automatic payment has been charged).`
        : `أُرسلت هذه الرسالة تلقائيًا عبر بوابة طلبات <span dir="ltr">i99.sa</span> الموثّقة بـ <span dir="ltr">Resend</span> (لا يوجد خصم تلقائي على العميل).`;

    return `<!DOCTYPE html>
<html lang="${isEn ? "en" : "ar"}" dir="${dir}">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#F4F1F9;font-family:${fontFamily};direction:${dir};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F4F1F9;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="620" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;width:100%;background:#FFFFFF;border-radius:16px;overflow:hidden;border:1px solid #E5DDF0;box-shadow:0 12px 32px rgba(51,7,95,0.08);">
          <!-- Royal Header -->
          <tr>
            <td style="background:#33075F;background:linear-gradient(135deg,#220442 0%,#33075F 62%,#4B1385 100%);padding:26px 28px 22px;border-bottom:3px solid #DFC492;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td valign="middle" align="${alignStart}">
                    <div style="display:inline-block;background:rgba(223,196,146,0.16);border:1px solid rgba(223,196,146,0.45);color:#DFC492;font-size:11.5px;font-weight:700;padding:4px 12px;border-radius:999px;margin-bottom:10px;">${escapeHtml(badgeText)}</div>
                    <h1 style="margin:0;font-size:21px;line-height:1.4;color:#FFFFFF;font-weight:700;">${escapeHtml(headline)}</h1>
                    <p style="margin:6px 0 0;font-size:12.5px;color:#D8CCE8;">${escapeHtml(refPrefix)} <span dir="ltr" style="color:#DFC492;font-weight:700;font-family:Menlo,Consolas,monospace;">${escapeHtml(refId)}</span></p>
                  </td>
                  <td width="64" valign="middle" align="${alignEnd}">
                    <img src="https://www.i99.sa/img/tech-icon-512.png" alt="99" width="52" height="52" style="display:block;border-radius:12px;border:1px solid rgba(223,196,146,0.4);">
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Structured Data Table -->
          <tr>
            <td style="padding:22px 24px 10px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #EFEAF6;border-radius:12px;overflow:hidden;border-collapse:separate;border-spacing:0;">
                ${rowsHtml}
              </table>
            </td>
          </tr>

          <!-- Action Button -->
          <tr>
            <td style="padding:14px 24px 26px;" align="${alignStart}">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="background:#33075F;border-radius:10px;">
                    <a href="${escapeHtml(replyHref)}" style="display:inline-block;padding:12px 22px;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:700;">${escapeHtml(replyBtnText)}</a>
                  </td>
                  <td width="10"></td>
                  <td style="background:#FAF8FD;border:1px solid #DFC492;border-radius:10px;">
                    <a href="${productsUrl}" target="_blank" style="display:inline-block;padding:11px 18px;color:#33075F;text-decoration:none;font-size:13.5px;font-weight:600;">${escapeHtml(productsBtnText)}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Official 99 Brand Signature Footer -->
          <tr>
            <td style="background:#FAF8FD;border-top:1px solid #E9E2F3;padding:20px 26px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td valign="top" style="${sigBorder}text-align:${alignStart};">
                    <div style="font-size:15px;font-weight:700;color:#33075F;">${sigTitle}</div>
                    <div style="font-size:12.5px;color:#5B4B72;margin-top:4px;line-height:1.7;">${sigSub}</div>
                  </td>
                </tr>
                <tr>
                  <td style="padding-top:12px;font-size:11.5px;color:#84749B;text-align:${alignStart};">${footNote}</td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

/**
 * Delivers structured inquiry/order notification to info@i99.sa (Fail-Closed):
 * Priority 1: Resend API (RESEND_API_KEY — native server-to-server, zero Cloudflare 403, free tier 3,000/mo).
 * Priority 2: Custom server webhook (I99_MAIL_WEBHOOK_URL).
 * Priority 3: Server-validated Web3Forms payload for Fail-Closed browser dispatch (avoids server-side Cloudflare 403).
 */
const prepareOrDeliverMail = async ({ subject, fromName, replyTo, fields, lang }) => {
    const accessKey = process.env.WEB3FORMS_ACCESS_KEY || DEFAULT_WEB3FORMS_KEY;
    const isEn = String(lang || (fields && fields.language) || "ar").toLowerCase().startsWith("en");
    const activeLabels = isEn ? FIELD_LABELS_EN : FIELD_LABELS_AR;
    const mailPayload = Object.assign(
        {
            access_key: accessKey,
            subject,
            from_name: fromName || (isEn ? "99 Tech Commerce (i99.sa)" : "99 للإعلام والتقنية (i99.sa)"),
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
        const textLines = Object.entries(fields || {}).map(([k, v]) => `${activeLabels[k] || k}: ${v}`);
        const htmlBody = renderBrandedEmailHtml({ subject, replyTo, fields, lang: isEn ? "en" : "ar" });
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
                    html: htmlBody,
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
