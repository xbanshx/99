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

const SERVICE_CATALOG = {
    archive_hybrid: {
        ar: "تشغيل أرشيف هجين — طلب تقييم",
        en: "Hybrid Archive Operations — Assessment Request",
        requiresWebsite: false,
        itemId: "i99_archive_hybrid"
    },
    pages_optimization: {
        ar: "فحص وتهيئة صفحات الخدمات — طلب عرض سعر",
        en: "Service Pages AI Optimization — Quote Request",
        requiresWebsite: true,
        itemId: "i99_pages_optimization"
    },
    new_pages: {
        ar: "إنشاء صفحات جديدة — طلب عرض سعر",
        en: "New Pages Creation — Quote Request",
        requiresWebsite: true,
        itemId: "i99_new_pages_addon"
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

    const dup = core.checkDuplicate(idemKey, fingerprint);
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
        server_timestamp_utc: serverNowIso,
        ip_hash: ipHash
    };

    try {
        const delivery = await core.prepareOrDeliverMail({
            subject: `[99 Tech Request] ${serviceDef.en} — ${company} (${requestId})`,
            fromName: "99 Tech Commerce (i99.sa)",
            replyTo: email,
            fields: {
                request_id: requestId,
                service: `${serviceDef.ar} / ${serviceDef.en}`,
                name: fullName,
                company_name: company,
                email,
                phone: phone || "—",
                website: website || "—",
                message: notes || "—",
                language: lang.toUpperCase(),
                submitted_at_utc: serverNowIso
            }
        });

        await core.persistRecord(Object.assign({}, record, { delivery_channel: delivery.channel }), "i99-service-requests.jsonl");

        const responsePayload = {
            ok: true,
            duplicate: false,
            request_id: requestId,
            service_key: serviceKey,
            service_label: serviceDef[lang],
            item_id: serviceDef.itemId,
            server_timestamp_utc: serverNowIso,
            server_delivered: delivery.serverDelivered,
            client_mail_dispatch: delivery.clientDispatch,
            message: lang === "en"
                ? "Your request has been received. Our team will respond via email shortly."
                : "تم استلام طلبك بنجاح. سيتواصل معك فريقنا قريبًا عبر البريد الإلكتروني."
        };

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
