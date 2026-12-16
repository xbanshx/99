/**
 * 99 Tech (i99.sa) — Annual Visibility Radar Subscription Request Endpoint
 * Path: POST /api/annual-radar-order
 *
 * SECURITY & COMMERCIAL CONTROLS:
 * - POST-only (405 on GET), <= 8 KB (413), honeypot check, strict validation (rejects "1.2", IPs, localhost)
 * - Mandatory explicit Terms consent + exact termsVersion + SHA-256 of approved terms text + consent proof hash
 * - Sliding-window IP rate limit (429 + Retry-After) + Idempotency-Key & fingerprint dedup
 * - Delivers verified subscription request + full consent proof to info@i99.sa via Web3Forms (Fail-Closed!)
 * - Hardcodes `payment_activated: false` until explicit owner approval & live Paylink API webhook integration
 */
const crypto = require("crypto");
const core = require("../lib/i99-request-core");

const APPROVED_TERMS_VERSION = "2026-12-16-v4";
const APPROVED_TERMS_URLS = {
    ar: "https://www.i99.sa/tech/products/terms/",
    en: "https://www.i99.sa/tech/products/en/terms/"
};
const APPROVED_TERMS_TEXT =
    "الشروط والأحكام العامة (2026-12-16-v4) وشروط الباقة السنوية لرادار الظهور وسياسة الخصوصية (PDPL): الباقة السنوية محددة المدة، ولا تتجدد تلقائيًا، ويمكن طلبها بصورة مستقلة دون اشتراط تدقيق مسبق. وفق المادة (13) من نظام التجارة الإلكترونية السعودي، لا نقدّم إلغاءً أو استردادًا اختياريًا بعد الشراء وبدء تنفيذ الخدمة الرقمية المخصصة، دون الإخلال بأي حقوق إلزامية يقررها النظام. 29,900 ر.س شاملة ضريبة القيمة المضافة (15%) لـ12 دورة رصد شهرية إجمالًا (الدورة الأولى خط أساس عند عدم وجود قياس سابق متوافق، وتبدأ المقارنة التاريخية من الدورة الثانية) إضافةً إلى 4 ملخصات تنفيذية ربع سنوية لموقع واحد. يخول التعاقد لمؤسسة 99 ذكر اسم العميل وشعاره ضمن قائمة عملائها دون كشف أي تقارير أو بيانات سرية، مع احتفاظ العميل بحق طلب الاستبعاد كتابيًا عبر info@i99.sa خلال 10 أيام عمل.";
const TERMS_TEXT_SHA256 = crypto.createHash("sha256").update(APPROVED_TERMS_TEXT, "utf8").digest("hex");
const ANNUAL_PRICE_SAR = 29900;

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
            return res.status(status).send(core.renderNoJsHtml(lang, false, lang === "en" ? "Unable to submit subscription request" : "تعذر إرسال طلب الاشتراك", msg, backPath));
        }
        return res.status(status).json(Object.assign({ ok: false, error: errorCode, message: msg }, extra || {}));
    };

    if (body.botcheck && String(body.botcheck).trim() !== "") {
        return fail(400, "SPAM_REJECTED", "تعذر قبول الطلب.", "Request could not be accepted.");
    }

    const ipHash = core.hashSalted(core.getClientIp(req));
    const rate = core.checkRateLimit(ipHash, "annual_radar");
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

    const fullName = core.sanitizeText(body.fullName, 100);
    const company = core.sanitizeText(body.company, 120);
    const domain = core.normalizeDomain(body.domain);
    const email = String(body.email || "").trim().toLowerCase();
    const phone = core.sanitizePhone(body.phone);
    const termsAccepted = body.termsAccepted === true || body.termsAccepted === "true" || body.termsAccepted === "on" || body.termsAccepted === "1";
    const termsVersion = String(body.termsVersion || "").trim();

    const fieldErrors = {};
    if (body.fullName !== undefined && fullName.length < 2) {
        fieldErrors.fullName = lang === "en" ? "Please enter your full name." : "يرجى إدخال الاسم الكامل.";
    }
    if (!company || company.length < 2) {
        fieldErrors.company = lang === "en" ? "Please enter your company name." : "يرجى إدخال اسم الشركة أو الجهة.";
    }
    if (!core.isValidDomain(domain)) {
        fieldErrors.domain = lang === "en" ? "Please enter a valid website domain (e.g., company.com)." : "يرجى إدخال رابط موقع إلكتروني صحيح (مثال: company.sa).";
    }
    if (!core.isValidEmail(email)) {
        fieldErrors.email = lang === "en" ? "Please enter a valid work email address." : "يرجى إدخال بريد إلكتروني صحيح.";
    }
    if (phone === null) {
        fieldErrors.phone = lang === "en" ? "Please enter a valid phone number or leave it blank." : "يرجى إدخال رقم تواصل صحيح أو تركه فارغًا.";
    }
    if (!termsAccepted) {
        fieldErrors.terms = lang === "en" ? "You must read and accept the service terms before continuing." : "يجب قراءة والموافقة على شروط الخدمة قبل المتابعة.";
    }
    if (termsVersion !== APPROVED_TERMS_VERSION) {
        fieldErrors.termsVersion = lang === "en" ? "Terms version mismatch. Please refresh and review the terms." : "نسخة الشروط غير متطابقة؛ يرجى تحديث الصفحة ومراجعة الشروط.";
    }

    if (Object.keys(fieldErrors).length > 0) {
        return fail(
            400,
            "VALIDATION_FAILED",
            "يرجى مراجعة الحقول المطلوبة والموافقة على شروط الخدمة قبل الإرسال.",
            "Please review all required fields and accept the service terms before submitting.",
            { fields: fieldErrors }
        );
    }

    const rawIdem = String((req.headers && req.headers["idempotency-key"]) || body.idempotencyKey || "").trim().slice(0, 80);
    const idemKey = rawIdem ? `ann_idem:${core.hashSalted(rawIdem)}` : "";
    const fingerprint = `ann_fp:${core.hashSalted(`${domain}|${email}|${company.toLowerCase()}|${termsVersion}`)}`;

    const dup = core.checkDuplicate(idemKey, fingerprint, Date.now(), "i99-annual-radar-orders.jsonl");
    if (dup) {
        const dupPayload = Object.assign({}, dup, { duplicate: true });
        if (parsed.isFormPost) {
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            return res.status(200).send(core.renderNoJsHtml(lang, true, lang === "en" ? "Subscription Request Already Recorded" : "تم استلام طلب الاشتراك مسبقًا", `${lang === "en" ? "Reference ID:" : "الرقم المرجعي:"} ${dup.order_id}`, backPath));
        }
        return res.status(200).json(dupPayload);
    }

    const serverNowIso = new Date().toISOString();
    const orderId = `RADAR99-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const consentProofHash = crypto
        .createHash("sha256")
        .update(`${orderId}|${domain}|${email}|${termsVersion}|${TERMS_TEXT_SHA256}|${serverNowIso}`)
        .digest("hex");

    const orderRecord = {
        order_id: orderId,
        product_id: "i99_radar_annual_12m",
        price_sar: ANNUAL_PRICE_SAR,
        currency: "SAR",
        vat_inclusive: true,
        payment_activated: false,
        status: "subscription_request_received",
        language: lang,
        full_name: fullName || "",
        company,
        domain,
        email,
        phone: phone || "",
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
                ? `[99 Annual Radar Subscription] ${company} — 29,900 SAR (${orderId})`
                : `[طلب اشتراك رادار سنوي 99] ${company} — 29,900 ر.س (${orderId})`,
            fromName: lang === "en" ? "99 Media & Tech (i99.sa)" : "99 للإعلام والتقنية (i99.sa)",
            replyTo: email,
            fields: {
                order_id: orderId,
                package: lang === "en"
                    ? "Visibility Radar — Annual (12 Monthly Cycles + 4 Quarterly Summaries · 29,900 SAR VAT-inclusive)"
                    : "رادار الظهور — سنوي (12 دورة شهرية + 4 ملخصات ربع سنوية · 29,900 ر.س شاملة الضريبة)",
                name: fullName || company,
                company_name: company,
                website_domain: domain,
                email,
                phone: phone || "—",
                terms_accepted: "YES (Explicit Opt-In)",
                terms_version: APPROVED_TERMS_VERSION,
                terms_url: APPROVED_TERMS_URLS[lang],
                terms_text_sha256: TERMS_TEXT_SHA256,
                consent_proof_hash: consentProofHash,
                server_timestamp_utc: serverNowIso,
                payment_status: "Awaiting Official Invoice & Payment Verification"
            }
        });

        const responsePayload = {
            ok: true,
            duplicate: false,
            order_id: orderId,
            product_id: "i99_radar_annual_12m",
            price_sar: ANNUAL_PRICE_SAR,
            currency: "SAR",
            payment_activated: false,
            terms_version: APPROVED_TERMS_VERSION,
            terms_text_sha256: TERMS_TEXT_SHA256,
            consent_proof_hash: consentProofHash,
            server_timestamp_utc: serverNowIso,
            server_delivered: delivery.serverDelivered,
            client_mail_dispatch: delivery.clientDispatch,
            message: lang === "en"
                ? "Your annual subscription request and terms acceptance have been recorded. Our team will contact you shortly with the official invoice to activate your subscription."
                : "تم استلام طلب الاشتراك السنوي وتوثيق موافقتك على الشروط بنجاح. سيتواصل معك فريقنا قريبًا لإصدار الفاتورة وتفعيل الباقة."
        };

        await core.persistRecord(
            Object.assign({}, orderRecord, {
                delivery_channel: delivery.channel,
                _idem_key: idemKey,
                _fingerprint: fingerprint,
                _cached_response: responsePayload
            }),
            "i99-annual-radar-orders.jsonl"
        );

        core.rememberSubmission(idemKey, fingerprint, responsePayload);

        if (parsed.isFormPost) {
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            return res.status(201).send(core.renderNoJsHtml(lang, true, lang === "en" ? "Annual Subscription Request Received" : "تم استلام طلب الاشتراك السنوي", `${responsePayload.message}<br><strong>${orderId}</strong>`, backPath));
        }

        return res.status(201).json(responsePayload);
    } catch (_) {
        return fail(
            502,
            "DELIVERY_FAILED",
            "تعذر تسجيل طلب الاشتراك حاليًا. لم يتم حفظ الطلب ولم يُخصم أي مبلغ؛ يرجى المحاولة مجددًا بعد لحظات.",
            "We could not record your subscription request right now. Nothing was charged; please try again shortly."
        );
    }
}

handler._resetForTests = core.resetStateForTests;
handler._validators = {
    normalizeDomain: core.normalizeDomain,
    isValidDomain: core.isValidDomain,
    isValidEmail: core.isValidEmail
};
handler._constants = { APPROVED_TERMS_VERSION, TERMS_TEXT_SHA256, ANNUAL_PRICE_SAR };

module.exports = handler;
