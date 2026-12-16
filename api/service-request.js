/**
 * 99 Tech (i99.sa) — Unified Commercial Request Endpoint
 * Path: POST /api/service-request
 *
 * Handles:
 * - Hybrid Archive Operations assessment ("اطلب تقييمًا" / "Request Assessment")
 * - Service Pages AI Optimization quote ("اطلب عرض سعر" / "Request Quote")
 * - New Pages Creation quote ("اطلب عرض سعر" / "Request Quote")
 * - General commercial contact ("تواصل معنا" / "Contact Us")
 *
 * Security & Reliability:
 * - POST-only (405 on GET), <= 8 KB (413), honeypot check, strict validation (rejects "1.2", IPs, bad emails)
 * - Sliding-window IP rate limit (429 + Retry-After) + Idempotency-Key & fingerprint dedup
 * - Delivers verified notification to info@i99.sa via existing i99.sa Web3Forms bridge
 * - Strictly Fail-Closed: NEVER returns success if delivery fails
 */
const crypto = require("crypto");
const core = require("../lib/i99-request-core");

const APPROVED_TERMS_VERSION = "2026-12-16-v4";
const APPROVED_TERMS_URLS = {
    ar: "https://www.i99.sa/tech/products/terms/",
    en: "https://www.i99.sa/tech/products/en/terms/"
};
const APPROVED_TERMS_SUMMARY =
    "الشروط والأحكام العامة لخدمات 99 للإعلام والتقنية (2026-12-16-v4) وسياسة الخصوصية (PDPL): نطاق الخدمات الرقمية المخصصة، الضريبة 15%، استثناء الاسترداد بعد بدء التنفيذ وفق المادة (13) من نظام التجارة الإلكترونية السعودي، حدود المسؤولية، وحق ذكر اسم وشعار العميل كمستفيد لدى 99 دون كشف بيانات سرية مع حق الاستبعاد الكتابي عبر info@i99.sa خلال 10 أيام عمل.";
const TERMS_TEXT_SHA256 = crypto.createHash("sha256").update(APPROVED_TERMS_SUMMARY, "utf8").digest("hex");

const SERVICE_CATALOG = {
    launch_audit: {
        ar: "تدقيق الانطلاق للظهور في الذكاء الاصطناعي (3,900 ر.س)",
        en: "AI Visibility Launch Audit (3,900 SAR)",
        requiresWebsite: true,
        itemId: "i99_audit_launch"
    },
    executive_audit: {
        ar: "التدقيق التنفيذي للظهور في الذكاء الاصطناعي (9,900 ر.س)",
        en: "AI Visibility Executive Audit (9,900 SAR)",
        requiresWebsite: true,
        itemId: "i99_audit_executive"
    },
    monthly_radar: {
        ar: "رادار الظهور الشهري (2,900 ر.س)",
        en: "Monthly Visibility Radar (2,900 SAR)",
        requiresWebsite: true,
        itemId: "i99_radar_monthly"
    },
    discovery_core: {
        ar: "تهيئة الاكتشاف الرقمي — الأساسية (5,900 ر.س)",
        en: "AI Discovery Readiness — Core (5,900 SAR)",
        requiresWebsite: true,
        itemId: "i99_discovery_core"
    },
    discovery_advanced: {
        ar: "تهيئة الاكتشاف الرقمي — المتقدمة (14,900 ر.س)",
        en: "AI Discovery Readiness — Advanced (14,900 SAR)",
        requiresWebsite: true,
        itemId: "i99_discovery_advanced"
    },
    pages_optimization: {
        ar: "تهيئة صفحات الخدمات (من 6,900 ر.س)",
        en: "Service Pages AI Optimization (From 6,900 SAR)",
        requiresWebsite: true,
        itemId: "i99_pages_optimization"
    },
    new_pages: {
        ar: "إنشاء صفحة جديدة (من 4,900 ر.س)",
        en: "New Service Page Creation (From 4,900 SAR)",
        requiresWebsite: true,
        itemId: "i99_new_pages_addon"
    },
    authority_core: {
        ar: "حملة بناء المرجعية الرقمية (من 14,900 ر.س)",
        en: "AI Authority Building Campaign — Core (From 14,900 SAR)",
        requiresWebsite: true,
        itemId: "i99_authority_core"
    },
    authority_advanced: {
        ar: "حملة المرجعية الرقمية المتقدمة (من 29,900 ر.س)",
        en: "AI Authority Building Campaign — Advanced (From 29,900 SAR)",
        requiresWebsite: true,
        itemId: "i99_authority_advanced"
    },
    visibility_launch: {
        ar: "باقة تأسيس الظهور الذكي المتكاملة (من 19,900 ر.س — بعرض سعر مؤكد ودون نشر مدفوع خارجي)",
        en: "AI Visibility Launch — Core Package (From 19,900 SAR — Quote-Confirmed, Excl. Paid Publishing)",
        requiresWebsite: true,
        itemId: "i99_visibility_launch"
    },
    visibility_launch_pr: {
        ar: "باقة تأسيس الظهور الذكي + النشر الخارجي (من 27,900 ر.س)",
        en: "AI Visibility Launch + External Publishing (From 27,900 SAR)",
        requiresWebsite: true,
        itemId: "i99_visibility_launch_pr"
    },
    enterprise_campaigns: {
        ar: "الحملات المؤسسية — طلب عرض سعر",
        en: "Enterprise Campaigns — Custom Quote",
        requiresWebsite: false,
        itemId: "i99_enterprise_campaigns"
    },
    archive_audit: {
        ar: "تدقيق الأرشيف الإعلامي — عرض سعر حسب عدد الساعات",
        en: "Media Archive Audit — Quote by Hours",
        requiresWebsite: false,
        itemId: "i99_archive_audit"
    },
    archive_hybrid: {
        ar: "تشغيل الأرشيف الهجين — عرض سعر + 15% من صافي الإيرادات",
        en: "Hybrid Archive Operations — Quote + 15% Net Revenue",
        requiresWebsite: false,
        itemId: "i99_archive_hybrid"
    },
    content_licensing: {
        ar: "ترخيص المحتوى الإعلامي — عمولة 20% بعقد خاص",
        en: "Media Content Licensing — 20% Commission Agreement",
        requiresWebsite: false,
        itemId: "i99_content_licensing"
    },
    deliverable_preview: {
        ar: "طلب معاينة توضيحية لشكل المخرجات",
        en: "Deliverable Format Preview Request",
        requiresWebsite: false,
        itemId: "i99_deliverable_preview"
    },
    general_contact: {
        ar: "تواصل تجاري — منتجات 99 التقنية",
        en: "Commercial Inquiry — 99 Tech Solutions",
        requiresWebsite: false,
        itemId: "i99_tech_general"
    }
};

async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (req.method !== "POST") {
        res.setHeader("Allow", "POST");
        return res.status(405).json({ ok: false, error: "METHOD_NOT_ALLOWED" });
    }

    let parsed;
    try {
        parsed = await core.parseRequestBody(req);
    } catch (err) {
        const code = err.statusCode || 400;
        return res.status(code).json({ ok: false, error: err.message || "BAD_REQUEST" });
    }

    const body = parsed.data || {};
    const lang = String(body.lang || "ar").toLowerCase() === "en" ? "en" : "ar";
    const backPath = lang === "en" ? "/tech/products/en/" : "/tech/products/";

    const fail = (status, errorCode, arMsg, enMsg, extra) => {
        const msg = lang === "en" ? enMsg : arMsg;
        if (parsed.isFormPost) {
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            return res.status(status).send(core.renderNoJsHtml(lang, false, lang === "en" ? "Unable to submit request" : "تعذر إرسال الطلب", msg, backPath));
        }
        return res.status(status).json(Object.assign({ ok: false, error: errorCode, message: msg }, extra || {}));
    };

    // Honeypot anti-spam trap
    if (body.botcheck && String(body.botcheck).trim() !== "") {
        return fail(400, "SPAM_REJECTED", "تعذر قبول الطلب.", "Request could not be accepted.");
    }

    const ipHash = core.hashSalted(core.getClientIp(req));
    const rate = core.checkRateLimit(ipHash, "service_request");
    if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSec));
        return fail(
            429,
            "RATE_LIMITED",
            "تم إرسال عدة طلبات خلال وقت قصير. يرجى الانتظار قليلًا ثم المحاولة مجددًا.",
            "Too many requests in a short period. Please wait a moment and try again.",
            { retry_after_seconds: rate.retryAfterSec }
        );
    }

    const serviceKey = String(body.serviceKey || "").trim();
    const serviceDef = SERVICE_CATALOG[serviceKey];
    if (!serviceDef) {
        return fail(400, "INVALID_SERVICE", "يرجى اختيار نوع الخدمة المطلوبة.", "Please select a valid service.");
    }

    const fullName = core.sanitizeText(body.fullName, 100);
    const company = core.sanitizeText(body.company, 120);
    const email = String(body.email || "").trim().toLowerCase();
    const rawWebsite = String(body.website || "").trim();
    const website = rawWebsite ? core.normalizeDomain(rawWebsite) : "";
    const phone = core.sanitizePhone(body.phone);
    const notes = core.sanitizeText(body.notes, 900);
    const termsAccepted = body.termsAccepted === true || body.termsAccepted === "true" || body.termsAccepted === "on" || body.termsAccepted === "1";
    const termsVersion = String(body.termsVersion || "").trim();

    const fieldErrors = {};
    if (!fullName || fullName.length < 2) {
        fieldErrors.fullName = lang === "en" ? "Please enter your full name." : "يرجى إدخال الاسم الكامل.";
    }
    if (!company || company.length < 2) {
        fieldErrors.company = lang === "en" ? "Please enter your company or organization name." : "يرجى إدخال اسم الشركة أو الجهة.";
    }
    if (!core.isValidEmail(email)) {
        fieldErrors.email = lang === "en" ? "Please enter a valid work email address." : "يرجى إدخال بريد إلكتروني صحيح.";
    }
    if (phone === null) {
        fieldErrors.phone = lang === "en" ? "Please enter a valid phone number or leave it blank." : "يرجى إدخال رقم تواصل صحيح أو تركه فارغًا.";
    }
    if (serviceDef.requiresWebsite) {
        if (!website || !core.isValidDomain(website)) {
            fieldErrors.website = lang === "en" ? "Please enter a valid website domain (e.g., company.com)." : "يرجى إدخال رابط موقع إلكتروني صحيح (مثال: company.sa).";
        }
    } else if (rawWebsite && !core.isValidDomain(website)) {
        fieldErrors.website = lang === "en" ? "Please enter a valid website domain or leave it blank." : "يرجى إدخال رابط موقع صحيح أو تركه فارغًا.";
    }
    if (!termsAccepted) {
        fieldErrors.terms = lang === "en" ? "You must read and accept the General Terms of Service and Privacy Policy to continue." : "يجب قراءة والموافقة على الشروط والأحكام العامة وسياسة الخصوصية قبل المتابعة.";
    }
    if (termsVersion && termsVersion !== APPROVED_TERMS_VERSION) {
        fieldErrors.terms = lang === "en" ? "Terms version mismatch. Please refresh the page and review the updated terms." : "نسخة الشروط غير متطابقة؛ يرجى تحديث الصفحة ومراجعة الشروط المحدثة.";
    }

    if (Object.keys(fieldErrors).length > 0) {
        return fail(
            400,
            "VALIDATION_FAILED",
            "يرجى مراجعة الحقول المطلوبة والتأكد من صحة البيانات.",
            "Please review the required fields and ensure all entries are valid.",
            { fields: fieldErrors }
        );
    }

    const rawIdem = String((req.headers && req.headers["idempotency-key"]) || body.idempotencyKey || "").trim().slice(0, 80);
    const idemKey = rawIdem ? `svc_idem:${core.hashSalted(rawIdem)}` : "";
    const fingerprint = `svc_fp:${core.hashSalted(`${serviceKey}|${email}|${company.toLowerCase()}|${website}`)}`;

    const dup = core.checkDuplicate(idemKey, fingerprint, Date.now(), "i99-service-requests.jsonl");
    if (dup) {
        const dupPayload = Object.assign({}, dup, { duplicate: true });
        if (parsed.isFormPost) {
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            return res.status(200).send(core.renderNoJsHtml(lang, true, lang === "en" ? "Request Already Received" : "تم استلام طلبك مسبقًا", `${lang === "en" ? "Reference ID:" : "الرقم المرجعي:"} ${dup.request_id}`, backPath));
        }
        return res.status(200).json(dupPayload);
    }

    const serverNowIso = new Date().toISOString();
    const requestId = `REQ99-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const consentProofHash = crypto
        .createHash("sha256")
        .update(`${requestId}|${serviceKey}|${email}|${APPROVED_TERMS_VERSION}|${TERMS_TEXT_SHA256}|${serverNowIso}`)
        .digest("hex");

    const record = {
        request_id: requestId,
        service_key: serviceKey,
        service_label: serviceDef[lang],
        item_id: serviceDef.itemId,
        language: lang,
        full_name: fullName,
        company,
        email,
        phone: phone || "",
        website: website || "",
        notes: notes || "",
        terms_accepted: true,
        terms_version: APPROVED_TERMS_VERSION,
        terms_url: APPROVED_TERMS_URLS[lang],
        terms_text_sha256: TERMS_TEXT_SHA256,
        consent_proof_hash: consentProofHash,
        server_timestamp_utc: serverNowIso,
        ip_hash: ipHash
    };

    try {
        const delivery = await core.prepareOrDeliverMail({
            lang,
            subject: lang === "en"
                ? `[99 Tech Request] ${serviceDef.en} — ${company} (${requestId})`
                : `[طلب تجاري 99] ${serviceDef.ar} — ${company} (${requestId})`,
            fromName: lang === "en" ? "99 Media & Tech (i99.sa)" : "99 للإعلام والتقنية (i99.sa)",
            replyTo: email,
            fields: {
                request_id: requestId,
                service: serviceDef[lang],
                name: fullName,
                company_name: company,
                email,
                phone: phone || "—",
                website: website || "—",
                message: notes || "—",
                terms_accepted: "YES (Explicit Opt-In)",
                terms_version: APPROVED_TERMS_VERSION,
                terms_url: APPROVED_TERMS_URLS[lang],
                consent_proof_hash: consentProofHash,
                language: lang.toUpperCase(),
                submitted_at_utc: serverNowIso
            }
        });

        const responsePayload = {
            ok: true,
            duplicate: false,
            request_id: requestId,
            service_key: serviceKey,
            service_label: serviceDef[lang],
            item_id: serviceDef.itemId,
            terms_version: APPROVED_TERMS_VERSION,
            consent_proof_hash: consentProofHash,
            server_timestamp_utc: serverNowIso,
            server_delivered: delivery.serverDelivered,
            client_mail_dispatch: delivery.clientDispatch,
            message: lang === "en"
                ? "Your request has been received. Our team will respond via email shortly."
                : "تم استلام طلبك بنجاح. سيتواصل معك فريقنا قريبًا عبر البريد الإلكتروني."
        };

        await core.persistRecord(
            Object.assign({}, record, {
                delivery_channel: delivery.channel,
                _idem_key: idemKey,
                _fingerprint: fingerprint,
                _cached_response: responsePayload
            }),
            "i99-service-requests.jsonl"
        );

        core.rememberSubmission(idemKey, fingerprint, responsePayload);

        if (parsed.isFormPost) {
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            return res.status(201).send(core.renderNoJsHtml(lang, true, lang === "en" ? "Request Received" : "تم استلام طلبك بنجاح", `${responsePayload.message}<br><strong>${requestId}</strong>`, backPath));
        }

        return res.status(201).json(responsePayload);
    } catch (_) {
        return fail(
            502,
            "DELIVERY_FAILED",
            "تعذر إرسال طلبك حاليًا. لم يتم تسجيل الطلب؛ يرجى المحاولة مجددًا بعد لحظات.",
            "We could not deliver your request right now. Nothing was submitted; please try again shortly."
        );
    }
}

handler._resetForTests = core.resetStateForTests;
handler._serviceCatalog = SERVICE_CATALOG;

module.exports = handler;
