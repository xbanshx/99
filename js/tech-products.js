/* ==========================================================================
   99 TECH — BILINGUAL COMMERCE CONTROLLER (v3.0)
   - Unified Request Side Panel (/api/service-request) + Annual Radar Subscription (/api/annual-radar-order)
   - Strict Domain & Email Validation (rejects "1.2", IPs, localhost, malformed emails)
   - Fail-Closed Server Confirmation · In-Flight Lock · Idempotency-Key · Draft Persistence
   - Strict Consent Banner & Privacy Controls · Centralized Allowlist Analytics Only
   ========================================================================== */
(function () {
    "use strict";

    const LANG = (document.documentElement.getAttribute("lang") || "ar").toLowerCase().startsWith("en") ? "en" : "ar";
    const TERMS_VERSION = "2026-12-16-v4";
    const DRAFT_KEY = `i99_annual_draft_${LANG}_v4`;
    const RESERVED_HOSTS = new Set(["localhost", "localhost.localdomain", "example.invalid"]);
    const RESERVED_TLDS = new Set(["local", "localhost", "internal", "invalid", "lan", "home", "corp"]);

    const COPY = LANG === "en" ? {
        panelRequestTitle: "Request Consultation & Quote",
        panelRequestSub: "Share a few details and our team will respond directly via email.",
        panelAnnualTitle: "Annual Visibility Radar Subscription",
        panelAnnualSub: "Fixed-term 12 monthly reports · 29,900 SAR (VAT-inclusive) · No auto-renewal.",
        panelCheckoutTitle: "Confirm Your Package",
        panelCheckoutSub: "Quick summary of what's included before proceeding to secure checkout.",
        checkoutNudge: "Please tick the agreement box above to proceed to checkout.",
        checkoutBtnPrefix: "Proceed to Secure Checkout — ",
        checkoutBtnArrow: " →",
        submitRequest: "Send Request",
        submittingRequest: "Sending request...",
        submitAnnual: "Submit Annual Subscription Request",
        submittingAnnual: "Submitting subscription request...",
        errFullName: "Please enter your full name.",
        errCompany: "Please enter your company or organization name.",
        errDomain: "Please enter a valid website domain (e.g., company.com).",
        errEmail: "Please enter a valid work email address.",
        errPhone: "Please enter a valid phone number or leave it blank.",
        errTerms: "Please read and accept the service terms to continue.",
        errServer: "We could not submit your request right now. Nothing was recorded; please try again shortly.",
        errTimeout: "The connection timed out before confirmation. Please check your connection and try again.",
        errOffline: "Could not reach the server. Please check your internet connection and try again.",
        okRequestTitle: "Request Received",
        okAnnualTitle: "Subscription Request Confirmed",
        refLabel: "Reference ID:",
        annualNextNote: "No payment has been charged yet. Our team will contact you shortly with the official invoice and activation steps.",
        requestNextNote: "Our team has received your inquiry and will follow up shortly via email.",
        termsHint: "Review the standalone terms before confirming.",
        websiteRequiredSuffix: "*",
        websiteOptionalSuffix: "(Optional)"
    } : {
        panelRequestTitle: "طلب خدمة أو عرض سعر",
        panelRequestSub: "أدخل بياناتك المختصرة وسيتواصل معك فريقنا مباشرة عبر البريد الإلكتروني.",
        panelAnnualTitle: "طلب الاشتراك في الرادار السنوي",
        panelAnnualSub: "12 تقريرًا شهريًا محدد المدة · 29,900 ر.س شاملة الضريبة · بلا تجديد تلقائي.",
        panelCheckoutTitle: "تأكيد طلب الباقة",
        panelCheckoutSub: "ملخص سريع لمواصفات باقتك قبل الانتقال إلى بوابة الدفع الآمن.",
        checkoutNudge: "أشّر على مربع الموافقة للمتابعة إلى الدفع.",
        checkoutBtnPrefix: "إتمام الدفع الآمن — ",
        checkoutBtnArrow: " ←",
        submitRequest: "إرسال الطلب",
        submittingRequest: "جاري إرسال الطلب...",
        submitAnnual: "إرسال طلب الاشتراك السنوي",
        submittingAnnual: "جاري توثيق طلب الاشتراك...",
        errFullName: "يرجى إدخال الاسم الكامل.",
        errCompany: "يرجى إدخال اسم الشركة أو الجهة.",
        errDomain: "يرجى إدخال رابط موقع إلكتروني صحيح (مثال: company.sa).",
        errEmail: "يرجى إدخال بريد إلكتروني صحيح.",
        errPhone: "يرجى إدخال رقم تواصل صحيح أو تركه فارغًا.",
        errTerms: "يرجى قراءة والموافقة على شروط الخدمة قبل المتابعة.",
        errServer: "تعذر إرسال طلبك حاليًا. لم يتم تسجيل الطلب ولم يُخصم أي مبلغ؛ يرجى المحاولة لاحقًا.",
        errTimeout: "انتهت مهلة الاتصال بالخادم قبل التأكيد. يرجى التحقق من الاتصال والمحاولة مجددًا.",
        errOffline: "تعذر الاتصال بالخادم. يرجى التحقق من اتصال الإنترنت والمحاولة مجددًا.",
        okRequestTitle: "تم استلام طلبك بنجاح",
        okAnnualTitle: "تم استلام طلب الاشتراك السنوي",
        refLabel: "الرقم المرجعي:",
        annualNextNote: "لم يُخصم أي مبلغ الآن. سيتواصل معك فريقنا قريبًا لإصدار الفاتورة وتفعيل الاشتراك.",
        requestNextNote: "وصل طلبك إلى فريقنا وسنتواصل معك قريبًا عبر البريد الإلكتروني.",
        termsHint: "يُرجى الاطلاع على شروط الخدمة المستقلة قبل التأكيد.",
        websiteRequiredSuffix: "*",
        websiteOptionalSuffix: "(اختياري)"
    };

    const CHECKOUT_PACKAGES = LANG === "en" ? {
        launch_audit: {
            title: "AI Visibility Launch Audit",
            price: "3,900 SAR",
            badge: "Delivered in 7 business days",
            pitch: "A decisive commercial diagnosis of how your brand appears in AI search, who wins buyer attention today, and what to fix first.",
            features: [
                "Documented visibility baseline across real buyer queries plus technical readiness check.",
                "Advisory diagnosis of visibility gaps and why key competitors appear ahead of you.",
                "Impact-ranked 30–90 day action roadmap ready for immediate execution."
            ]
        },
        executive_audit: {
            title: "Executive AI Visibility Audit",
            price: "9,900 SAR",
            badge: "Delivered in 14 business days",
            pitch: "Deep strategic diagnosis paired with leadership decision alignment and hands-on 30-day implementation follow-up.",
            features: [
                "Full strategic diagnosis with deep competitor external source-gap analysis.",
                "Executive decision session to align priorities directly with your leadership team.",
                "30-day implementation follow-up plus a shareable readiness card (with your permission)."
            ]
        },
        monthly_radar: {
            title: "Visibility Radar — Monthly",
            price: "2,900 SAR",
            badge: "Single cycle · No auto-renewal",
            pitch: "Focused recurring visibility tracking against your primary market competitors — independently orderable with zero auto-billing.",
            features: [
                "Focused periodic benchmark of your brand presence against core competitors.",
                "Cycle 1 establishes your baseline; historical trend tracking begins from Cycle 2.",
                "Tactical movement alerts and focused priority actions tied to the current cycle."
            ]
        }
    } : {
        launch_audit: {
            title: "تدقيق الانطلاق",
            price: "3,900 ر.س",
            badge: "التسليم خلال 7 أيام عمل",
            pitch: "الصورة الكاملة لحضور خدماتك في البحث بالذكاء الاصطناعي، ومن يتقدم عليك اليوم، وما الذي يجب إصلاحه أولًا.",
            features: [
                "توثيق دقيق لمستوى ظهور علامتك أمام استفسارات العملاء الفعلية مع فحص الجاهزية التقنية.",
                "تحليل استشاري واضح للفجوات والمصادر وأسباب تقدم المنافسين في النتائج.",
                "خارطة طريق تنفيذية عملية مرتبة بالأثر (30–90 يومًا) جاهزة للتنفيذ الفوري."
            ]
        },
        executive_audit: {
            title: "التدقيق التنفيذي",
            price: "9,900 ر.س",
            badge: "التسليم خلال 14 يوم عمل",
            pitch: "تشخيص استراتيجي معمّق يرافقه توجيه قيادي مباشر ومتابعة فعلية لترجمة التوصيات إلى نتائج ملموسة.",
            features: [
                "التشخيص الاستراتيجي الكامل مع تحليل معمّق لفجوة المصادر الخارجية للمنافسين.",
                "جلسة قرار تنفيذية لمراجعة النتائج وترتيب أولويات فريقك مباشرة.",
                "متابعة تنفيذية لمدة 30 يومًا وبطاقة جاهزية قابلة للمشاركة بإذنك."
            ]
        },
        monthly_radar: {
            title: "رادار الظهور — شهري",
            price: "2,900 ر.س",
            badge: "تقرير واحد · بلا تجديد تلقائي",
            pitch: "رصد دوري مركّز لمؤشرات ظهورك الأساسية أمام أبرز منافسيك — خدمة مستقلة دون أي تجديد أو خصم تلقائي.",
            features: [
                "رصد دوري مركّز لحضور علامتك وحركة أبرز منافسيك في إجابات الذكاء الاصطناعي.",
                "تؤسّس دورتك الأولى خط الأساس، وتبدأ المقارنة التاريخية من الدورة الثانية.",
                "تنبيهات وتوصيات تكتيكية فورية مرتبطة بتغيّرات هذه الدورة."
            ]
        }
    };

    const SERVICES_REQUIRING_WEBSITE = new Set([
        "launch_audit",
        "executive_audit",
        "monthly_radar",
        "discovery_core",
        "discovery_advanced",
        "pages_optimization",
        "new_pages",
        "authority_core",
        "authority_advanced",
        "visibility_launch",
        "visibility_launch_pr"
    ]);

    // -----------------------------------------------------------------------
    // 1. STRICT VALIDATORS (100% Parity with lib/i99-request-core.js)
    // -----------------------------------------------------------------------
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
        const validAlpha = /^[a-z]{2,24}$/.test(tld);
        const validPuny = /^xn--[a-z0-9-]{2,59}$/.test(tld) && !tld.endsWith("-");
        return validAlpha || validPuny;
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

    const isValidPhoneOptional = (raw) => {
        const cleaned = String(raw || "").trim();
        if (!cleaned) return true;
        const digits = cleaned.replace(/\D/g, "");
        return digits.length >= 7 && digits.length <= 16;
    };

    const makeIdempotencyKey = (prefix) => {
        if (window.crypto && typeof window.crypto.randomUUID === "function") {
            return `${prefix}-${window.crypto.randomUUID()}`;
        }
        return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    };

    // -----------------------------------------------------------------------
    // 2. MOBILE NAVIGATION DRAWER
    // -----------------------------------------------------------------------
    const initMobileNav = () => {
        const btn = document.getElementById("mobile-menu-btn");
        const drawer = document.getElementById("mobile-drawer");
        if (!btn || !drawer) return;

        const close = (restoreFocus) => {
            drawer.hidden = true;
            btn.setAttribute("aria-expanded", "false");
            if (restoreFocus) btn.focus();
        };

        btn.addEventListener("click", () => {
            const willOpen = drawer.hidden;
            drawer.hidden = !willOpen;
            btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
        });

        drawer.querySelectorAll("a, button").forEach((el) => {
            el.addEventListener("click", () => close(false));
        });

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && !drawer.hidden) close(true);
        });
    };

    // -----------------------------------------------------------------------
    // 3. PRIVACY CONSENT BANNER
    // -----------------------------------------------------------------------
    const initConsentBanner = () => {
        const banner = document.getElementById("consent-banner");
        const acceptBtn = document.getElementById("consent-accept");
        const declineBtn = document.getElementById("consent-decline");
        const prefsBtn = document.getElementById("privacy-settings-btn");
        if (!banner || !window.i99Analytics) return;

        const decision = window.i99Analytics.getConsentDecision();
        if (decision === "unset") {
            banner.hidden = false;
        }

        if (acceptBtn) {
            acceptBtn.addEventListener("click", () => {
                window.i99Analytics.setConsent(true);
                banner.hidden = true;
            });
        }
        if (declineBtn) {
            declineBtn.addEventListener("click", () => {
                window.i99Analytics.setConsent(false);
                banner.hidden = true;
            });
        }
        if (prefsBtn) {
            prefsBtn.addEventListener("click", () => {
                banner.hidden = false;
                if (acceptBtn) acceptBtn.focus();
            });
        }
    };

    // -----------------------------------------------------------------------
    // 4. UNIFIED SIDE PANEL (COMMERCIAL REQUESTS + ANNUAL RADAR SUBSCRIPTION)
    // -----------------------------------------------------------------------
    const initCommercePanel = () => {
        const backdrop = document.getElementById("commerce-panel-backdrop");
        const panelTitle = document.getElementById("panel-title");
        const panelSub = document.getElementById("panel-subtitle");
        const closeBtn = document.getElementById("panel-close-btn");

        const reqForm = document.getElementById("service-request-form");
        const annForm = document.getElementById("annual-radar-form");
        const checkoutBox = document.getElementById("checkout-confirm-box");
        const receiptBox = document.getElementById("panel-receipt");
        const receiptTitle = document.getElementById("receipt-title");
        const receiptMsg = document.getElementById("receipt-msg");
        const receiptRef = document.getElementById("receipt-ref");
        const receiptClose = document.getElementById("receipt-close-btn");

        if (!backdrop || !reqForm || !annForm) return;

        let lastTrigger = null;
        let reqSubmitting = false;
        let annSubmitting = false;
        let reqIdemKey = "";
        let annIdemKey = "";
        let activeCheckoutUrl = "";
        let activeCheckoutProductId = "";
        let activeCheckoutPrice = 0;

        // Value-First Checkout Confirmation elements
        const checkoutPkgBadge = document.getElementById("checkout-pkg-badge");
        const checkoutPkgTitle = document.getElementById("checkout-pkg-title");
        const checkoutPkgPrice = document.getElementById("checkout-pkg-price");
        const checkoutPkgPitch = document.getElementById("checkout-pkg-pitch");
        const checkoutPkgFeatures = document.getElementById("checkout-pkg-features");
        const checkoutProceedBtn = document.getElementById("checkout-proceed-btn");
        const checkoutConsentWrap = document.getElementById("checkout-consent-wrap");
        const checkoutTerms = document.getElementById("checkout-terms");
        const checkoutTermsErr = document.getElementById("err-checkout-terms");
        const hasCheckoutBox = Boolean(checkoutBox && checkoutProceedBtn && checkoutTerms);

        // Service Request elements
        const svcSelect = document.getElementById("req-service");
        const reqName = document.getElementById("req-name");
        const reqCompany = document.getElementById("req-company");
        const reqEmail = document.getElementById("req-email");
        const reqPhone = document.getElementById("req-phone");
        const reqWebsiteWrap = document.getElementById("req-website-wrap");
        const reqWebsiteLabelFlag = document.getElementById("req-website-flag");
        const reqWebsite = document.getElementById("req-website");
        const reqNotes = document.getElementById("req-notes");
        const reqTerms = document.getElementById("req-terms");
        const reqBot = document.getElementById("req-botcheck");
        const reqErrorBanner = document.getElementById("req-submit-error");
        const reqSubmitBtn = document.getElementById("req-submit-btn");

        // Annual Radar elements
        const annName = document.getElementById("annual-name");
        const annCompany = document.getElementById("annual-company");
        const annDomain = document.getElementById("annual-domain");
        const annEmail = document.getElementById("annual-email");
        const annPhone = document.getElementById("annual-phone");
        const annTerms = document.getElementById("annual-terms");
        const annBot = document.getElementById("annual-botcheck");
        const annErrorBanner = document.getElementById("annual-submit-error");
        const annSubmitBtn = document.getElementById("annual-buy");

        const setFieldErr = (inputEl, errId, msg) => {
            const errEl = document.getElementById(errId);
            if (errEl) errEl.textContent = msg || "";
            if (inputEl) inputEl.setAttribute("aria-invalid", msg ? "true" : "false");
        };

        const syncWebsiteRequirement = () => {
            if (!svcSelect || !reqWebsiteWrap || !reqWebsite) return;
            const val = svcSelect.value;
            const needed = SERVICES_REQUIRING_WEBSITE.has(val);
            const hideCompletely = val === "archive_audit" || val === "archive_hybrid" || val === "content_licensing" || val === "deliverable_preview";
            reqWebsiteWrap.hidden = hideCompletely;
            reqWebsite.required = needed;
            if (reqWebsiteLabelFlag) {
                reqWebsiteLabelFlag.textContent = needed ? COPY.websiteRequiredSuffix : COPY.websiteOptionalSuffix;
                reqWebsiteLabelFlag.className = needed ? "req" : "opt";
            }
            if (hideCompletely) setFieldErr(reqWebsite, "err-req-website", "");
        };

        const hasAnnualForm = Boolean(annName && annCompany && annDomain && annEmail && annPhone && annTerms && annSubmitBtn);

        const saveAnnualDraft = () => {
            if (!hasAnnualForm) return;
            try {
                sessionStorage.setItem(DRAFT_KEY, JSON.stringify({
                    name: annName.value,
                    company: annCompany.value,
                    domain: annDomain.value,
                    email: annEmail.value,
                    phone: annPhone.value
                }));
            } catch (_) {}
        };

        const loadAnnualDraft = () => {
            if (!hasAnnualForm) return;
            try {
                const raw = sessionStorage.getItem(DRAFT_KEY);
                if (!raw) return;
                const d = JSON.parse(raw);
                if (d.name && !annName.value) annName.value = d.name;
                if (d.company && !annCompany.value) annCompany.value = d.company;
                if (d.domain && !annDomain.value) annDomain.value = d.domain;
                if (d.email && !annEmail.value) annEmail.value = d.email;
                if (d.phone && !annPhone.value) annPhone.value = d.phone;
            } catch (_) {}
        };

        const validateAnnual = (showErrors) => {
            if (!hasAnnualForm) return false;
            const nameOk = annName.value.trim().length >= 2;
            const companyOk = annCompany.value.trim().length >= 2;
            const domainOk = isValidDomain(annDomain.value);
            const emailOk = isValidEmail(annEmail.value);
            const phoneOk = isValidPhoneOptional(annPhone.value);
            const termsOk = Boolean(annTerms.checked);

            if (showErrors) {
                setFieldErr(annName, "err-annual-name", nameOk ? "" : COPY.errFullName);
                setFieldErr(annCompany, "err-annual-company", companyOk ? "" : COPY.errCompany);
                setFieldErr(annDomain, "err-annual-domain", domainOk ? "" : COPY.errDomain);
                setFieldErr(annEmail, "err-annual-email", emailOk ? "" : COPY.errEmail);
                setFieldErr(annPhone, "err-annual-phone", phoneOk ? "" : COPY.errPhone);
                setFieldErr(annTerms, "err-annual-terms", termsOk ? "" : COPY.errTerms);
            }

            const allValid = nameOk && companyOk && domainOk && emailOk && phoneOk && termsOk;
            annSubmitBtn.disabled = annSubmitting || !allValid;
            return allValid;
        };

        const validateRequest = (showErrors) => {
            const nameOk = reqName.value.trim().length >= 2;
            const companyOk = reqCompany.value.trim().length >= 2;
            const emailOk = isValidEmail(reqEmail.value);
            const phoneOk = isValidPhoneOptional(reqPhone.value);
            const svc = svcSelect.value;
            const rawSite = reqWebsite.value.trim();
            const siteRequired = SERVICES_REQUIRING_WEBSITE.has(svc);
            const siteOk = reqWebsiteWrap.hidden
                ? true
                : siteRequired
                    ? isValidDomain(rawSite)
                    : (!rawSite || isValidDomain(rawSite));
            const termsOk = reqTerms ? Boolean(reqTerms.checked) : true;

            if (showErrors) {
                setFieldErr(reqName, "err-req-name", nameOk ? "" : COPY.errFullName);
                setFieldErr(reqCompany, "err-req-company", companyOk ? "" : COPY.errCompany);
                setFieldErr(reqEmail, "err-req-email", emailOk ? "" : COPY.errEmail);
                setFieldErr(reqPhone, "err-req-phone", phoneOk ? "" : COPY.errPhone);
                setFieldErr(reqWebsite, "err-req-website", siteOk ? "" : COPY.errDomain);
                if (reqTerms) setFieldErr(reqTerms, "err-req-terms", termsOk ? "" : COPY.errTerms);
            }
            return nameOk && companyOk && emailOk && phoneOk && siteOk && termsOk;
        };

        const openPanel = ({ mode, serviceKey, triggerEl }) => {
            lastTrigger = triggerEl || document.activeElement;
            receiptBox.hidden = true;
            if (reqErrorBanner) reqErrorBanner.hidden = true;
            if (annErrorBanner) annErrorBanner.hidden = true;
            if (checkoutBox) checkoutBox.hidden = true;

            if (mode === "checkout" && hasCheckoutBox && triggerEl) {
                const pkgKey = triggerEl.getAttribute("data-checkout-key") || "launch_audit";
                const pkg = CHECKOUT_PACKAGES[pkgKey] || CHECKOUT_PACKAGES.launch_audit;
                panelTitle.textContent = COPY.panelCheckoutTitle;
                panelSub.textContent = COPY.panelCheckoutSub;
                reqForm.hidden = true;
                annForm.hidden = true;
                checkoutBox.hidden = false;

                activeCheckoutUrl = triggerEl.getAttribute("data-checkout-url") || "";
                activeCheckoutProductId = triggerEl.getAttribute("data-product-id") || "";
                activeCheckoutPrice = Number(triggerEl.getAttribute("data-product-price") || 0) || 0;

                if (checkoutPkgBadge) checkoutPkgBadge.textContent = pkg.badge;
                if (checkoutPkgTitle) checkoutPkgTitle.textContent = pkg.title;
                if (checkoutPkgPrice) checkoutPkgPrice.textContent = pkg.price;
                if (checkoutPkgPitch) checkoutPkgPitch.textContent = pkg.pitch;
                if (checkoutPkgFeatures) {
                    checkoutPkgFeatures.innerHTML = "";
                    pkg.features.forEach((txt) => {
                        const li = document.createElement("li");
                        li.textContent = txt;
                        checkoutPkgFeatures.appendChild(li);
                    });
                }
                checkoutProceedBtn.textContent = `${COPY.checkoutBtnPrefix}${pkg.price}${COPY.checkoutBtnArrow}`;
                checkoutTerms.checked = false;
                if (checkoutTermsErr) checkoutTermsErr.textContent = "";
                if (checkoutConsentWrap) checkoutConsentWrap.classList.remove("is-nudged");
            } else if (mode === "annual" && hasAnnualForm) {
                panelTitle.textContent = COPY.panelAnnualTitle;
                panelSub.textContent = COPY.panelAnnualSub;
                reqForm.hidden = true;
                annForm.hidden = false;
                loadAnnualDraft();
                annTerms.checked = false;
                annIdemKey = "";
                validateAnnual(false);
            } else {
                panelTitle.textContent = COPY.panelRequestTitle;
                panelSub.textContent = COPY.panelRequestSub;
                annForm.hidden = true;
                reqForm.hidden = false;
                if (serviceKey && svcSelect) svcSelect.value = serviceKey;
                if (reqTerms) {
                    reqTerms.checked = false;
                    setFieldErr(reqTerms, "err-req-terms", "");
                }
                syncWebsiteRequirement();
                reqIdemKey = "";
            }

            backdrop.hidden = false;
            document.body.style.overflow = "hidden";
            const panelBody = backdrop.querySelector(".panel-body");
            if (panelBody) panelBody.scrollTop = 0;
            requestAnimationFrame(() => {
                backdrop.classList.add("is-open");
                const firstFocus = (mode === "checkout" && hasCheckoutBox)
                    ? checkoutProceedBtn
                    : (mode === "annual" && hasAnnualForm)
                        ? annName
                        : reqName;
                if (firstFocus) firstFocus.focus();
            });
        };

        const closePanel = () => {
            backdrop.classList.remove("is-open");
            backdrop.hidden = true;
            document.body.style.overflow = "";
            if (lastTrigger && typeof lastTrigger.focus === "function") {
                lastTrigger.focus();
            }
        };

        // Wire all unified modal triggers
        document.querySelectorAll("[data-open-panel]").forEach((btn) => {
            btn.addEventListener("click", (e) => {
                e.preventDefault();
                const mode = btn.getAttribute("data-open-panel") || "request";
                const serviceKey = btn.getAttribute("data-service-key") || "general_contact";
                openPanel({ mode, serviceKey, triggerEl: btn });
            });
        });

        closeBtn.addEventListener("click", closePanel);
        if (receiptClose) receiptClose.addEventListener("click", closePanel);
        backdrop.addEventListener("click", (e) => {
            if (e.target === backdrop) closePanel();
        });
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && !backdrop.hidden) closePanel();
        });

        if (svcSelect) {
            svcSelect.addEventListener("change", () => {
                syncWebsiteRequirement();
                reqIdemKey = "";
            });
        }

        // Live validation on Annual Radar inputs + checkbox
        if (hasAnnualForm) {
            [annName, annCompany, annDomain, annEmail, annPhone].forEach((el) => {
                el.addEventListener("input", () => {
                    annIdemKey = "";
                    annErrorBanner.hidden = true;
                    saveAnnualDraft();
                    validateAnnual(false);
                });
                el.addEventListener("blur", () => validateAnnual(true));
            });

            annTerms.addEventListener("change", () => {
                annIdemKey = "";
                annErrorBanner.hidden = true;
                setFieldErr(annTerms, "err-annual-terms", annTerms.checked ? "" : COPY.errTerms);
                validateAnnual(false);
            });
        }

        // Clear request error on edit
        [reqName, reqCompany, reqEmail, reqPhone, reqWebsite, reqNotes].forEach((el) => {
            el.addEventListener("input", () => {
                reqIdemKey = "";
                reqErrorBanner.hidden = true;
            });
        });

        if (reqTerms) {
            reqTerms.addEventListener("change", () => {
                reqIdemKey = "";
                reqErrorBanner.hidden = true;
                setFieldErr(reqTerms, "err-req-terms", reqTerms.checked ? "" : COPY.errTerms);
            });
        }

        // Value-First Checkout Drawer: prominent Pay CTA above + mandatory unchecked consent below
        if (hasCheckoutBox) {
            checkoutTerms.addEventListener("change", () => {
                if (checkoutTerms.checked) {
                    if (checkoutTermsErr) checkoutTermsErr.textContent = "";
                    if (checkoutConsentWrap) checkoutConsentWrap.classList.remove("is-nudged");
                }
            });

            checkoutProceedBtn.addEventListener("click", () => {
                if (!checkoutTerms.checked) {
                    if (checkoutTermsErr) checkoutTermsErr.textContent = COPY.checkoutNudge;
                    if (checkoutConsentWrap) {
                        checkoutConsentWrap.classList.remove("is-nudged");
                        void checkoutConsentWrap.offsetWidth;
                        checkoutConsentWrap.classList.add("is-nudged");
                    }
                    checkoutTerms.focus();
                    return;
                }
                if (!activeCheckoutUrl || !activeCheckoutUrl.startsWith("https://payment.paylink.sa/pay/product/")) {
                    return;
                }
                if (window.i99Analytics && typeof window.i99Analytics.trackEvent === "function") {
                    window.i99Analytics.trackEvent("checkout_start", {
                        item_id: activeCheckoutProductId,
                        value: activeCheckoutPrice,
                        currency: "SAR",
                        terms_version: TERMS_VERSION
                    });
                }
                window.open(activeCheckoutUrl, "_blank", "noopener,noreferrer");
                closePanel();
            });
        }

        const confirmMailDelivery = async (data, signal) => {
            if (data.server_delivered === true || data.duplicate === true) return true;
            const dispatch = data.client_mail_dispatch;
            if (!dispatch || !dispatch.endpoint || !dispatch.payload) return false;

            const mailResp = await fetch(dispatch.endpoint, {
                method: "POST",
                headers: { "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify(dispatch.payload),
                signal
            });
            let mailJson = null;
            try { mailJson = await mailResp.json(); } catch (_) {}
            return Boolean(mailResp.ok && mailJson && mailJson.success === true);
        };

        // Submit Unified Service Request -> POST /api/service-request (Fail-Closed Two-Phase)
        reqForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            if (reqSubmitting) return;
            reqErrorBanner.hidden = true;

            if (!validateRequest(true)) return;

            reqSubmitting = true;
            reqSubmitBtn.disabled = true;
            reqSubmitBtn.textContent = COPY.submittingRequest;
            if (!reqIdemKey) reqIdemKey = makeIdempotencyKey("req99");

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 14000);

            try {
                const resp = await fetch(reqForm.getAttribute("action") || "/api/service-request", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        Accept: "application/json",
                        "Idempotency-Key": reqIdemKey
                    },
                    body: JSON.stringify({
                        lang: LANG,
                        serviceKey: svcSelect.value,
                        fullName: reqName.value.trim(),
                        company: reqCompany.value.trim(),
                        email: reqEmail.value.trim().toLowerCase(),
                        phone: reqPhone.value.trim(),
                        website: reqWebsiteWrap.hidden ? "" : normalizeDomain(reqWebsite.value),
                        notes: reqNotes.value.trim(),
                        termsAccepted: reqTerms ? Boolean(reqTerms.checked) : true,
                        termsVersion: TERMS_VERSION,
                        botcheck: reqBot ? reqBot.value : "",
                        idempotencyKey: reqIdemKey
                    }),
                    signal: controller.signal
                });

                let data = null;
                try { data = await resp.json(); } catch (_) {}

                if (resp.ok && data && data.ok === true && data.request_id) {
                    const delivered = await confirmMailDelivery(data, controller.signal);
                    if (!delivered) {
                        reqErrorBanner.textContent = COPY.errServer;
                        reqErrorBanner.hidden = false;
                        return;
                    }
                    if (window.i99Analytics) {
                        window.i99Analytics.trackLeadConfirmed({
                            formId: "service-request-form",
                            division: "tech_products",
                            scope: data.service_key || svcSelect.value,
                            leadId: data.request_id,
                            itemId: data.item_id
                        });
                    }
                    reqForm.reset();
                    reqForm.hidden = true;
                    receiptTitle.textContent = COPY.okRequestTitle;
                    receiptMsg.textContent = COPY.requestNextNote;
                    receiptRef.textContent = `${COPY.refLabel} ${data.request_id}`;
                    receiptBox.hidden = false;
                } else {
                    if (data && data.fields) {
                        if (data.fields.fullName) setFieldErr(reqName, "err-req-name", data.fields.fullName);
                        if (data.fields.company) setFieldErr(reqCompany, "err-req-company", data.fields.company);
                        if (data.fields.email) setFieldErr(reqEmail, "err-req-email", data.fields.email);
                        if (data.fields.phone) setFieldErr(reqPhone, "err-req-phone", data.fields.phone);
                        if (data.fields.website) setFieldErr(reqWebsite, "err-req-website", data.fields.website);
                        if (data.fields.terms && reqTerms) setFieldErr(reqTerms, "err-req-terms", data.fields.terms);
                    }
                    reqErrorBanner.textContent = (data && data.message) || COPY.errServer;
                    reqErrorBanner.hidden = false;
                }
            } catch (err) {
                reqErrorBanner.textContent = (err && err.name === "AbortError") ? COPY.errTimeout : COPY.errOffline;
                reqErrorBanner.hidden = false;
            } finally {
                clearTimeout(timer);
                reqSubmitting = false;
                reqSubmitBtn.disabled = false;
                reqSubmitBtn.textContent = COPY.submitRequest;
            }
        });

        // Submit Annual Radar Subscription -> POST /api/annual-radar-order (Fail-Closed Two-Phase)
        annForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            if (!hasAnnualForm || annSubmitting) return;
            annErrorBanner.hidden = true;

            if (!validateAnnual(true)) return;

            annSubmitting = true;
            annSubmitBtn.disabled = true;
            annSubmitBtn.textContent = COPY.submittingAnnual;
            if (!annIdemKey) annIdemKey = makeIdempotencyKey("ann99");

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 14000);

            try {
                const resp = await fetch(annForm.getAttribute("action") || "/api/annual-radar-order", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        Accept: "application/json",
                        "Idempotency-Key": annIdemKey
                    },
                    body: JSON.stringify({
                        lang: LANG,
                        fullName: annName.value.trim(),
                        company: annCompany.value.trim(),
                        domain: normalizeDomain(annDomain.value),
                        email: annEmail.value.trim().toLowerCase(),
                        phone: annPhone.value.trim(),
                        termsAccepted: true,
                        termsVersion: TERMS_VERSION,
                        botcheck: annBot ? annBot.value : "",
                        idempotencyKey: annIdemKey
                    }),
                    signal: controller.signal
                });

                let data = null;
                try { data = await resp.json(); } catch (_) {}

                if (resp.ok && data && data.ok === true && data.order_id) {
                    const delivered = await confirmMailDelivery(data, controller.signal);
                    if (!delivered) {
                        annErrorBanner.textContent = COPY.errServer;
                        annErrorBanner.hidden = false;
                        return;
                    }
                    if (window.i99Analytics) {
                        window.i99Analytics.trackLeadConfirmed({
                            formId: "annual-radar-form",
                            division: "tech_products",
                            scope: "annual_radar_12m",
                            leadId: data.order_id,
                            itemId: "i99_radar_annual_12m",
                            value: 29900
                        });
                    }
                    try { sessionStorage.removeItem(DRAFT_KEY); } catch (_) {}
                    annForm.reset();
                    annTerms.checked = false;
                    annForm.hidden = true;
                    receiptTitle.textContent = COPY.okAnnualTitle;
                    receiptMsg.textContent = COPY.annualNextNote;
                    receiptRef.textContent = `${COPY.refLabel} ${data.order_id}`;
                    receiptBox.hidden = false;
                } else {
                    if (data && data.fields) {
                        if (data.fields.fullName) setFieldErr(annName, "err-annual-name", data.fields.fullName);
                        if (data.fields.company) setFieldErr(annCompany, "err-annual-company", data.fields.company);
                        if (data.fields.domain) setFieldErr(annDomain, "err-annual-domain", data.fields.domain);
                        if (data.fields.email) setFieldErr(annEmail, "err-annual-email", data.fields.email);
                        if (data.fields.phone) setFieldErr(annPhone, "err-annual-phone", data.fields.phone);
                        if (data.fields.terms) setFieldErr(annTerms, "err-annual-terms", data.fields.terms);
                    }
                    annErrorBanner.textContent = (data && data.message) || COPY.errServer;
                    annErrorBanner.hidden = false;
                }
            } catch (err) {
                annErrorBanner.textContent = (err && err.name === "AbortError") ? COPY.errTimeout : COPY.errOffline;
                annErrorBanner.hidden = false;
            } finally {
                clearTimeout(timer);
                annSubmitting = false;
                annSubmitBtn.textContent = COPY.submitAnnual;
                validateAnnual(false);
            }
        });
    };

    // -----------------------------------------------------------------------
    // 5. EXECUTIVE DELIVERABLE PREVIEW TABS
    // -----------------------------------------------------------------------
    const initDossierTabs = () => {
        const tabs = Array.from(document.querySelectorAll(".dossier-tab[data-dossier-tab]"));
        if (!tabs.length) return;
        const panels = Array.from(document.querySelectorAll("[data-dossier-panel]"));

        const activate = (targetKey) => {
            tabs.forEach((t) => {
                const isSelected = t.getAttribute("data-dossier-tab") === targetKey;
                t.setAttribute("aria-selected", isSelected ? "true" : "false");
            });
            panels.forEach((p) => {
                p.hidden = p.getAttribute("data-dossier-panel") !== targetKey;
            });
        };

        tabs.forEach((t) => {
            t.addEventListener("click", () => activate(t.getAttribute("data-dossier-tab")));
        });
    };

    // -----------------------------------------------------------------------
    // 6. INTERACTIVE DECISION NAVIGATOR (DIAGNOSIS / MONITORING / EXECUTION)
    // -----------------------------------------------------------------------
    const initDecisionRouter = () => {
        const pills = Array.from(document.querySelectorAll(".decision-pill[data-goal]"));
        const cueBox = document.getElementById("decision-cue");
        const cueText = document.getElementById("decision-cue-text");
        const cueLink = document.getElementById("decision-cue-link");
        if (!pills.length || !cueBox || !cueText || !cueLink) return;

        const cards = {
            launch: document.getElementById("launch-audit"),
            exec: document.getElementById("executive-audit"),
            monthly: document.getElementById("radar-monthly"),
            annual: document.getElementById("radar-annual")
        };

        const MAP = LANG === "en" ? {
            all: { highlight: [], text: "", href: "", cta: "" },
            diagnosis: {
                highlight: ["launch", "exec"],
                text: "Start with Launch Audit (3,900 SAR) for rapid clarity, or Executive Audit (9,900 SAR) for leadership alignment and 30-day follow-up.",
                href: "#launch-audit",
                cta: "View Audit Packages →"
            },
            monitoring: {
                highlight: ["monthly", "annual"],
                text: "No prerequisite audit required: choose Monthly Radar (2,900 SAR, Cycle 1 sets baseline) or Annual Radar (29,900 SAR for 12 total cycles + 4 quarterly summaries — 4,900 SAR savings).",
                href: "#radar-monthly",
                cta: "View Radar Packages →"
            },
            discovery: {
                highlight: [],
                text: "Need technical readiness? Explore AI Discovery Readiness (5,900 / 14,900 SAR) and Service Pages Optimization (from 6,900 SAR).",
                href: "#ai-discovery",
                cta: "Go to AI Discovery & Pages →"
            },
            authority: {
                highlight: [],
                text: "Ready to scale citations or launch end-to-end? Explore AI Authority Building (from 14,900 SAR) or the integrated AI Visibility Launch package (from 19,900 SAR, quote-confirmed).",
                href: "#ai-authority",
                cta: "Go to Authority & Launch Bundle →"
            }
        } : {
            all: { highlight: [], text: "", href: "", cta: "" },
            diagnosis: {
                highlight: ["launch", "exec"],
                text: "ابدأ بتدقيق الانطلاق (3,900 ر.س) لوضوح سريع، أو التدقيق التنفيذي (9,900 ر.س) لجلسة القرار والمتابعة لمدة 30 يومًا.",
                href: "#launch-audit",
                cta: "انتقل إلى باقات التدقيق ←"
            },
            monitoring: {
                highlight: ["monthly", "annual"],
                text: "بدون اشتراط تدقيق مسبق: اختر الرادار الشهري (2,900 ر.س — الدورة الأولى تؤسّس خط الأساس) أو الرادار السنوي (29,900 ر.س لـ 12 دورة إجمالًا + 4 ملخصات ربع سنوية — توفير 4,900 ر.س).",
                href: "#radar-monthly",
                cta: "انتقل إلى باقات الرادار ←"
            },
            discovery: {
                highlight: [],
                text: "تحتاج تهيئة تقنية وتأسيسًا للفهرسة والصفحات؟ استعرض «تهيئة الاكتشاف الرقمي» (5,900 / 14,900 ر.س) و«تهيئة صفحات الخدمات» (من 6,900 ر.س).",
                href: "#ai-discovery",
                cta: "انتقل إلى الاكتشاف والصفحات ←"
            },
            authority: {
                highlight: [],
                text: "تستهدف بناء المرجعية الرقمية أو إطلاقًا متكاملًا؟ استعرض «حملات بناء المرجعية» (من 14,900 ر.س) أو «باقة تأسيس الظهور الذكي» (من 19,900 ر.س بعرض سعر مؤكد).",
                href: "#ai-authority",
                cta: "انتقل إلى المرجعية وباقة التأسيس ←"
            }
        };

        const applyGoal = (goal) => {
            const cfg = MAP[goal] || MAP.all;
            pills.forEach((p) => p.setAttribute("aria-pressed", p.getAttribute("data-goal") === goal ? "true" : "false"));

            const hasSelection = cfg.highlight.length > 0;
            Object.entries(cards).forEach(([k, el]) => {
                if (!el) return;
                el.classList.toggle("is-highlighted", hasSelection && cfg.highlight.includes(k));
                el.classList.toggle("is-dimmed", hasSelection && !cfg.highlight.includes(k));
            });

            if (cfg.text) {
                cueText.textContent = cfg.text;
                cueLink.setAttribute("href", cfg.href);
                cueLink.textContent = cfg.cta;
                cueBox.hidden = false;
            } else {
                cueBox.hidden = true;
            }
        };

        pills.forEach((p) => {
            p.addEventListener("click", () => {
                const goal = p.getAttribute("data-goal") || "all";
                applyGoal(goal);
            });
        });
    };

    // -----------------------------------------------------------------------
    // 4B. INLINE CARD CHECKOUT CONSENT (UNCHECKED CHECKBOX DIRECTLY ENABLES BUY BUTTON)
    // -----------------------------------------------------------------------
    const initInlineCheckoutConsent = () => {
        const boxes = Array.from(document.querySelectorAll("input[data-checkout-consent]"));
        if (!boxes.length) return;

        const syncAll = () => {
            boxes.forEach((cb) => {
                const btnId = cb.getAttribute("data-checkout-consent");
                const btn = btnId ? document.getElementById(btnId) : null;
                cb.checked = false;
                if (btn) btn.disabled = true;
            });
        };

        boxes.forEach((cb) => {
            const btnId = cb.getAttribute("data-checkout-consent");
            const btn = btnId ? document.getElementById(btnId) : null;
            if (!btn) return;

            cb.checked = false;
            btn.disabled = true;

            cb.addEventListener("change", () => {
                btn.disabled = !cb.checked;
            });

            btn.addEventListener("click", () => {
                if (!cb.checked) {
                    btn.disabled = true;
                    return;
                }
                const url = btn.getAttribute("data-direct-checkout") || "";
                if (!url.startsWith("https://payment.paylink.sa/pay/product/")) return;
                if (window.i99Analytics && typeof window.i99Analytics.trackEvent === "function") {
                    window.i99Analytics.trackEvent("checkout_start", {
                        item_id: btn.getAttribute("data-product-id") || "",
                        value: Number(btn.getAttribute("data-product-price") || 0) || 0,
                        currency: "SAR",
                        terms_version: TERMS_VERSION
                    });
                }
                window.open(url, "_blank", "noopener,noreferrer");
            });
        });

        window.addEventListener("pageshow", syncAll);
    };

    const init = () => {
        initMobileNav();
        initConsentBanner();
        initInlineCheckoutConsent();
        initCommercePanel();
        initDossierTabs();
        initDecisionRouter();
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
