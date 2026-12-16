/**
 * 99 Tech (i99.sa) — Private Post-Payment Client Onboarding Endpoint
 * Path: POST /api/client-onboarding
 *
 * Security & Reliability:
 * - POST-only (405 on GET), <= 8 KB (413), honeypot check, strict validation
 * - Mandatory explicit Terms v4 consent + SHA-256 consent proof
 * - Auto-calculates Saudi Sun-Thu business-day delivery date
 * - Delivers structured branded Resend email to info@i99.sa + ready-to-import 99-VIE JSON block
 */
const crypto = require("crypto");
const core = require("../lib/i99-request-core");
const syncQueue = require("../lib/i99-sync-queue");

const APPROVED_TERMS_VERSION = "2026-12-16-v4";

const ONBOARDING_PACKAGES = {
    launch_audit: { ar: "تدقيق الانطلاق للظهور في الذكاء الاصطناعي", en: "AI Visibility Launch Audit", businessDays: 7 },
    executive_audit: { ar: "التدقيق التنفيذي للظهور في الذكاء الاصطناعي", en: "Executive AI Visibility Audit", businessDays: 14 },
    monthly_radar: { ar: "رادار الظهور الشهري (دورة واحدة)", en: "Monthly Visibility Radar", businessDays: 10 },
    annual_radar: { ar: "رادار الظهور السنوي (12 دورة)", en: "Annual Visibility Radar", businessDays: 14 },
    discovery_core: { ar: "تهيئة الاكتشاف الرقمي الأساسية", en: "AI Discovery Readiness — Core", businessDays: 10 },
    discovery_advanced: { ar: "تهيئة الاكتشاف الرقمي المتقدمة", en: "AI Discovery Readiness — Advanced", businessDays: 21 },
    pages_optimization: { ar: "تهيئة صفحات الخدمات", en: "Service Pages AI Optimization", businessDays: 10 },
    authority_core: { ar: "حملة بناء المرجعية الرقمية", en: "AI Authority Building Campaign", businessDays: 30 },
    visibility_launch: { ar: "باقة تأسيس الظهور الذكي المتكاملة", en: "AI Visibility Launch Package", businessDays: 45 },
    other: { ar: "خدمة مخصصة أخرى", en: "Custom Service", businessDays: 10 }
};

function addSaudiBusinessDays(startDate, businessDays) {
    const d = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()));
    let left = Math.max(1, Number(businessDays) || 7);
    while (left > 0) {
        d.setUTCDate(d.getUTCDate() + 1);
        const day = d.getUTCDay(); // 5 = Fri, 6 = Sat
        if (day !== 5 && day !== 6) left -= 1;
    }
    return d.toISOString().slice(0, 10);
}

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
        return res.status(err.statusCode || 400).json({ ok: false, error: err.message || "BAD_REQUEST" });
    }

    const body = parsed.data || {};
    const lang = String(body.lang || "ar").toLowerCase() === "en" ? "en" : "ar";

    const fail = (status, errorCode, arMsg, enMsg, extra) =>
        res.status(status).json(Object.assign({ ok: false, error: errorCode, message: lang === "en" ? enMsg : arMsg }, extra || {}));

    if (body.botcheck && String(body.botcheck).trim() !== "") {
        return fail(400, "SPAM_REJECTED", "تعذر قبول النموذج.", "Submission could not be accepted.");
    }

    const ipHash = core.hashSalted(core.getClientIp(req));
    const rate = core.checkRateLimit(ipHash, "client_onboarding");
    if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSec));
        return fail(429, "RATE_LIMITED", "تم إرسال عدة محاولات خلال وقت قصير. يرجى الانتظار قليلًا.", "Too many attempts. Please wait a moment.");
    }

    const packageKey = String(body.packageKey || "").trim();
    const pkg = ONBOARDING_PACKAGES[packageKey];
    const company = core.sanitizeText(body.company, 140);
    const website = core.normalizeDomain(body.website);
    const city = core.sanitizeText(body.city, 140);
    const services = core.sanitizeText(body.services, 500);
    const languages = core.sanitizeText(body.languages, 80);
    const competitors = core.sanitizeText(body.competitors, 500);
    const socialLinks = core.sanitizeText(body.socialLinks, 500);
    const pastSeo = core.sanitizeText(body.pastSeo, 300);
    const pressLinks = core.sanitizeText(body.pressLinks, 700);
    const awards = core.sanitizeText(body.awards, 400);
    const negativePress = core.sanitizeText(body.negativePress, 400);
    const contactName = core.sanitizeText(body.contactName, 100);
    const email = String(body.email || "").trim().toLowerCase();
    const phone = core.sanitizePhone(body.phone);
    const decisionMaker = core.sanitizeText(body.decisionMaker, 120);
    const couponOrInvoice = core.sanitizeText(body.couponOrInvoice, 80);
    const assetsUrl = core.sanitizeText(body.assetsUrl, 300);
    const analyticsAccess = core.sanitizeText(body.analyticsAccess, 120);
    const termsAccepted = body.termsAccepted === true || body.termsAccepted === "true" || body.termsAccepted === "on" || body.termsAccepted === "1";
    const termsVersion = String(body.termsVersion || "").trim();

    const fieldErrors = {};
    if (!pkg) fieldErrors.packageKey = "يرجى اختيار الباقة المشتراة.";
    if (!company || company.length < 2) fieldErrors.company = "يرجى إدخال اسم المنشأة الرسمي.";
    if (!core.isValidDomain(website)) fieldErrors.website = "يرجى إدخال رابط موقع إلكتروني صحيح (مثال: company.sa).";
    if (!services || services.length < 3) fieldErrors.services = "يرجى ذكر أهم الخدمات أو المنتجات الأساسية.";
    if (!contactName || contactName.length < 2) fieldErrors.contactName = "يرجى إدخال اسم نقطة التواصل.";
    if (!core.isValidEmail(email)) fieldErrors.email = "يرجى إدخال بريد إلكتروني صحيح.";
    if (phone === null) fieldErrors.phone = "يرجى إدخال رقم تواصل صحيح أو تركه فارغًا.";
    if (!termsAccepted || (termsVersion && termsVersion !== APPROVED_TERMS_VERSION)) {
        fieldErrors.terms = "يرجى تأكيد الموافقة على الشروط والأحكام وسياسة الخصوصية.";
    }

    if (Object.keys(fieldErrors).length > 0) {
        return fail(400, "VALIDATION_FAILED", "يرجى مراجعة الحقول المطلوبة وإكمالها.", "Please review and complete the required fields.", { fields: fieldErrors });
    }

    const rawIdem = String((req.headers && req.headers["idempotency-key"]) || body.idempotencyKey || "").trim().slice(0, 80);
    const idemKey = rawIdem ? `onb_idem:${core.hashSalted(rawIdem)}` : "";
    const fingerprint = `onb_fp:${core.hashSalted(`${packageKey}|${website}|${email}`)}`;
    const dup = core.checkDuplicate(idemKey, fingerprint, Date.now(), "i99-client-onboarding.jsonl");
    if (dup) {
        return res.status(200).json(Object.assign({}, dup, { duplicate: true }));
    }

    const now = new Date();
    const serverNowIso = now.toISOString();
    const onboardingId = `ONB99-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const dueDate = addSaudiBusinessDays(now, pkg.businessDays);
    const consentProofHash = crypto
        .createHash("sha256")
        .update(`${onboardingId}|${packageKey}|${website}|${email}|${APPROVED_TERMS_VERSION}|${serverNowIso}`)
        .digest("hex");

    const vieImportPayload = {
        onboarding_id: onboardingId,
        package_key: packageKey,
        coupon_or_invoice: couponOrInvoice,
        company,
        website,
        city,
        services,
        languages,
        competitors,
        social_links: socialLinks,
        press_links: pressLinks,
        awards,
        negative_press: negativePress,
        contact_name: contactName,
        email,
        phone: phone || "",
        decision_maker: decisionMaker,
        assets_url: assetsUrl,
        analytics_access: analyticsAccess,
        submitted_at_utc: serverNowIso
    };

    try {
        const delivery = await core.prepareOrDeliverMail({
            lang: "ar",
            subject: `[بدء تنفيذ 99] ${company} — ${pkg.ar} (${onboardingId})`,
            fromName: "99 للإعلام والتقنية — بدء الخدمة (i99.sa)",
            replyTo: email,
            fields: {
                request_id: onboardingId,
                service: `${pkg.ar} (التسليم المتوقع: ${dueDate})`,
                company_name: company,
                website,
                name: contactName,
                email,
                phone: phone || "—",
                coupon_or_invoice: couponOrInvoice || "—",
                city_branches: city || "—",
                core_services: services,
                search_languages: languages || "—",
                competitors: competitors || "—",
                gbp_and_social: socialLinks || "—",
                past_seo: pastSeo || "—",
                press_and_mentions: pressLinks || "—",
                awards_and_partners: awards || "—",
                negative_coverage: negativePress || "—",
                decision_maker: decisionMaker || "—",
                assets_url: assetsUrl || "—",
                analytics_access: analyticsAccess || "—",
                terms_version: APPROVED_TERMS_VERSION,
                consent_proof_hash: consentProofHash,
                vie_import_json: JSON.stringify(vieImportPayload),
                submitted_at_utc: serverNowIso
            }
        });

        let syncQueued = false;
        try {
            const qRes = await syncQueue.enqueueOnboarding(vieImportPayload);
            syncQueued = Boolean(qRes && qRes.queued);
        } catch (_) {
            syncQueued = false;
        }

        const responsePayload = {
            ok: true,
            duplicate: false,
            onboarding_id: onboardingId,
            package_key: packageKey,
            package_label: pkg[lang],
            due_date_estimate: dueDate,
            business_days: pkg.businessDays,
            terms_version: APPROVED_TERMS_VERSION,
            consent_proof_hash: consentProofHash,
            server_timestamp_utc: serverNowIso,
            server_delivered: delivery.serverDelivered,
            sync_queued: syncQueued,
            client_mail_dispatch: delivery.clientDispatch,
            message: `تم استلام ملف بدء الخدمة بنجاح (${onboardingId}). موعد التسليم المتوقع: ${dueDate} (${pkg.businessDays} أيام عمل).`
        };

        await core.persistRecord(
            Object.assign({}, vieImportPayload, {
                due_date_estimate: dueDate,
                consent_proof_hash: consentProofHash,
                delivery_channel: delivery.channel,
                _idem_key: idemKey,
                _fingerprint: fingerprint,
                _cached_response: responsePayload
            }),
            "i99-client-onboarding.jsonl"
        );
        core.rememberSubmission(idemKey, fingerprint, responsePayload);

        return res.status(201).json(responsePayload);
    } catch (_) {
        return fail(502, "DELIVERY_FAILED", "تعذر إرسال البيانات حاليًا؛ يرجى المحاولة مرة أخرى بعد لحظات.", "Unable to deliver right now; please try again shortly.");
    }
}

handler._resetForTests = core.resetStateForTests;
module.exports = handler;
