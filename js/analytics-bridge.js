/* ==========================================================================
   99 MEDIA & TECH (i99.sa) — ENTERPRISE PRIVACY-FIRST ANALYTICS BRIDGE v3.0
   Zero visual impact · Zero render blocking · Strict Allowlist · Zero PII
   --------------------------------------------------------------------------
   - Strict Opt-In Consent Mode v2 when <html data-consent-mode="strict">
     (defaults to DENIED; zero cookies, zero Clarity, zero storage until opt-in)
   - Respects Global Privacy Control (GPC) & Do Not Track (DNT)
   - Strict Parameter Allowlist (drops every unknown key + scrubs PII values)
   - Excludes automated/local/test runs from production sales/lead reports
   - Stable Commercial Product Funnel Tracking (view_item_list, view_item,
     select_item, begin_checkout, request_quote; server-confirmed generate_lead)
   - Never fires `purchase` from client clicks; never leaks mailto/form PII
   ========================================================================== */
(function () {
    "use strict";

    if (window.__i99AnalyticsInit) return;
    window.__i99AnalyticsInit = true;

    const CONFIG = {
        GA4_MEASUREMENT_ID: "G-SBQ4DKVCV8",
        CLARITY_ID: "zjf4dy26hv",
        ATTRIBUTION_TTL_MS: 90 * 24 * 60 * 60 * 1000,
        CLICK_DEDUP_MS: 1200
    };

    const urlParams = new URLSearchParams(window.location.search);
    const STRICT_CONSENT = document.documentElement.getAttribute("data-consent-mode") === "strict";
    const DEBUG_MODE = urlParams.get("i99_debug") === "1" || urlParams.get("gtm_debug") !== null;

    const isTestTraffic = () => {
        const h = (window.location.hostname || "").toLowerCase();
        return (
            h === "localhost" ||
            h === "127.0.0.1" ||
            h === "::1" ||
            h.endsWith(".local") ||
            navigator.webdriver === true ||
            urlParams.get("i99_test") === "1" ||
            DEBUG_MODE
        );
    };

    // -----------------------------------------------------------------------
    // 1. PRIVACY & CONSENT MANAGEMENT (Default-Denied in strict mode + GPC/DNT)
    // -----------------------------------------------------------------------
    const CONSENT_KEY = "i99_analytics_consent";

    const isBrowserOptOut = () =>
        navigator.globalPrivacyControl === true ||
        navigator.doNotTrack === "1" ||
        window.doNotTrack === "1";

    const readConsentDecision = () => {
        if (isBrowserOptOut()) return "denied";
        try {
            const saved = localStorage.getItem(CONSENT_KEY);
            if (saved === "granted" || saved === "denied") return saved;
        } catch (_) {}
        return STRICT_CONSENT ? "unset" : "granted";
    };

    let consentDecision = readConsentDecision();
    let consentGranted = consentDecision === "granted";

    const clearTrackingStorageAndCookies = () => {
        try {
            localStorage.removeItem("i99_first_touch");
            sessionStorage.removeItem("i99_last_touch");
        } catch (_) {}

        try {
            const names = document.cookie
                .split(";")
                .map((c) => c.split("=")[0].trim())
                .filter((n) => /^(_ga|_gid|_gat|_clck|_clsk)/.test(n));
            const host = window.location.hostname;
            const rootDomain = host.split(".").slice(-2).join(".");
            names.forEach((name) => {
                document.cookie = `${name}=; Max-Age=0; path=/; SameSite=Lax`;
                if (host && host !== "localhost" && !/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
                    document.cookie = `${name}=; Max-Age=0; path=/; domain=.${host}; SameSite=Lax`;
                    document.cookie = `${name}=; Max-Age=0; path=/; domain=.${rootDomain}; SameSite=Lax`;
                }
            });
        } catch (_) {}
    };

    let gtagInitialized = false;

    const ensureGtagLoaded = () => {
        if (!STRICT_CONSENT || !consentGranted || gtagInitialized) return;
        gtagInitialized = true;
        if (typeof window.gtag === "function") {
            window.gtag("js", new Date());
            window.gtag("config", CONFIG.GA4_MEASUREMENT_ID, {
                send_page_view: false,
                allow_google_signals: false,
                allow_ad_personalization_signals: false
            });
        }
        if (!isTestTraffic() && !document.querySelector('script[src*="googletagmanager.com/gtag/js"]')) {
            const s = document.createElement("script");
            s.async = true;
            s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(CONFIG.GA4_MEASUREMENT_ID)}`;
            document.head.appendChild(s);
        }
    };

    const syncGtagConsent = (granted) => {
        if (typeof window.gtag !== "function") return;
        window.gtag("consent", "update", {
            analytics_storage: granted ? "granted" : "denied",
            ad_storage: "denied",
            ad_user_data: "denied",
            ad_personalization: "denied"
        });
    };

    const applyConsentState = (granted) => {
        const allow = Boolean(granted) && !isBrowserOptOut();
        consentGranted = allow;
        consentDecision = allow ? "granted" : "denied";

        try {
            localStorage.setItem(CONSENT_KEY, consentDecision);
        } catch (_) {}

        if (allow) {
            ensureGtagLoaded();
        }
        syncGtagConsent(allow);

        if (typeof window.clarity === "function") {
            try { window.clarity("consent", allow); } catch (_) {}
        }

        if (allow) {
            captureAttribution();
            sendCleanPageView();
            scheduleClarityLoad();
            trackProductCatalogList();
        } else {
            clearTrackingStorageAndCookies();
        }

        document.dispatchEvent(new CustomEvent("i99:consentchange", { detail: { granted: allow, decision: consentDecision } }));
    };

    // Enforce initial consent state immediately
    syncGtagConsent(consentGranted);

    // -----------------------------------------------------------------------
    // 2. STRICT ALLOWLIST PARAMETER SANITIZER (Zero PII Ever Leaves Browser)
    // -----------------------------------------------------------------------
    const ALLOWED_PARAMS = new Set([
        "division",
        "page_language",
        "device_category",
        "acq_source",
        "acq_medium",
        "acq_campaign",
        "first_landing_page",
        "item_id",
        "item_name",
        "item_category",
        "item_list_id",
        "item_list_name",
        "product_family",
        "currency",
        "value",
        "cta_type",
        "placement",
        "payment_provider",
        "quote_channel",
        "contact_method",
        "from_estimator",
        "file_name",
        "file_extension",
        "link_domain",
        "content_type",
        "form_id",
        "form_name",
        "form_destination",
        "lead_id",
        "service_category",
        "lead_channel",
        "terms_version",
        "traffic_type",
        "debug_mode",
        "items"
    ]);

    const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
    const PHONE_RE = /(\+?\d[\d\s\-()]{7,}\d)/;
    const QUERY_OR_SCHEME_RE = /^(mailto:|tel:|javascript:)|\?.*=/i;

    const sanitizeScalar = (v) => {
        if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
        if (typeof v === "boolean") return v;
        const str = String(v).trim().slice(0, 90);
        if (!str || EMAIL_RE.test(str) || PHONE_RE.test(str) || QUERY_OR_SCHEME_RE.test(str)) {
            return undefined;
        }
        return str;
    };

    const sanitizeItem = (item) => {
        if (!item || typeof item !== "object") return null;
        const out = {};
        ["item_id", "item_name", "item_category", "currency", "price", "quantity"].forEach((k) => {
            if (item[k] === undefined || item[k] === null || item[k] === "") return;
            const v = sanitizeScalar(item[k]);
            if (v !== undefined) out[k] = v;
        });
        return out.item_id ? out : null;
    };

    const sanitizeParams = (obj) => {
        const clean = {};
        if (!obj || typeof obj !== "object") return clean;
        for (const [rawKey, rawVal] of Object.entries(obj)) {
            if (rawVal === undefined || rawVal === null || rawVal === "") continue;
            const key = String(rawKey).toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 40);
            if (!ALLOWED_PARAMS.has(key)) continue;

            if (key === "items" && Array.isArray(rawVal)) {
                const safeItems = rawVal.map(sanitizeItem).filter(Boolean).slice(0, 12);
                if (safeItems.length) clean.items = safeItems;
                continue;
            }

            const val = sanitizeScalar(rawVal);
            if (val !== undefined) clean[key] = val;
        }
        return clean;
    };

    // -----------------------------------------------------------------------
    // 3. ATTRIBUTION ENGINE (Runs ONLY when consentGranted === true)
    // -----------------------------------------------------------------------
    const TRACKED_PARAMS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "gclid", "fbclid", "ttclid", "li_fat_id"];

    const getDeviceCategory = () => {
        const w = window.innerWidth || 1280;
        if (w <= 640) return "mobile";
        if (w <= 1024) return "tablet";
        return "desktop";
    };

    const getDivision = () => {
        const p = window.location.pathname.toLowerCase();
        if (p.startsWith("/tech/products")) return "tech_products";
        if (p.startsWith("/media")) return "media";
        if (p.startsWith("/tech")) return "tech";
        if (p.startsWith("/insights")) return "insights";
        return "portal";
    };

    const getPageLanguage = () => (document.documentElement.lang === "en" ? "en" : "ar");

    const getGAClientId = () => {
        if (!consentGranted) return "";
        try {
            const match = document.cookie.match(/(?:^|;\s*)_ga=GA\d\.\d\.(\d+\.\d+)/);
            return match ? match[1] : "";
        } catch (_) {
            return "";
        }
    };

    const getExternalReferrerHost = () => {
        try {
            if (!document.referrer) return "direct";
            const u = new URL(document.referrer);
            if (u.hostname === window.location.hostname || u.hostname.endsWith(".i99.sa") || u.hostname === "i99.sa") {
                return "";
            }
            return u.hostname;
        } catch (_) {
            return "direct";
        }
    };

    const AI_REFERRER_MAP = [
        { pattern: /(?:^|\.)(?:chatgpt\.com|chat\.openai\.com)$/i, source: "chatgpt" },
        { pattern: /(?:^|\.)perplexity\.ai$/i, source: "perplexity" },
        { pattern: /(?:^|\.)(?:gemini\.google\.com|bard\.google\.com)$/i, source: "gemini" },
        { pattern: /(?:^|\.)claude\.ai$/i, source: "claude" },
        { pattern: /(?:^|\.)copilot\.microsoft\.com$/i, source: "copilot" },
        { pattern: /(?:^|\.)meta\.ai$/i, source: "meta_ai" },
        { pattern: /(?:^|\.)(?:grok\.com|x\.ai)$/i, source: "grok" }
    ];

    const detectAiReferrer = (host) => {
        if (!host || host === "direct") return null;
        for (const entry of AI_REFERRER_MAP) {
            if (entry.pattern.test(host)) return entry.source;
        }
        return null;
    };

    const captureAttribution = () => {
        if (!consentGranted) return;
        const now = Date.now();
        const found = {};
        let hasCampaign = false;
        TRACKED_PARAMS.forEach((k) => {
            const val = urlParams.get(k);
            if (val) {
                found[k] = val.slice(0, 80);
                hasCampaign = true;
            }
        });

        const refHost = getExternalReferrerHost();
        const aiRefSource = detectAiReferrer(refHost);
        const landing = window.location.pathname || "/";
        const snapshot = Object.assign(
            {
                utm_source: found.utm_source || (found.gclid ? "google" : found.fbclid ? "meta" : found.ttclid ? "tiktok" : found.li_fat_id ? "linkedin" : (aiRefSource || refHost || "direct")),
                utm_medium: found.utm_medium || (found.gclid || found.fbclid || found.ttclid || found.li_fat_id ? "cpc" : (aiRefSource ? "ai_referral" : (refHost && refHost !== "direct" ? "referral" : "none"))),
                utm_campaign: found.utm_campaign || "(none)",
                landing_page: landing,
                referrer_host: refHost || "direct",
                captured_at: new Date(now).toISOString()
            },
            found
        );

        try {
            const existingRaw = localStorage.getItem("i99_first_touch");
            let validFirst = null;
            if (existingRaw) {
                const parsed = JSON.parse(existingRaw);
                if (parsed && parsed._exp && parsed._exp > now) validFirst = parsed;
            }
            if (!validFirst) {
                localStorage.setItem("i99_first_touch", JSON.stringify(Object.assign({ _exp: now + CONFIG.ATTRIBUTION_TTL_MS }, snapshot)));
            }
        } catch (_) {}

        try {
            if (hasCampaign || !sessionStorage.getItem("i99_last_touch")) {
                sessionStorage.setItem("i99_last_touch", JSON.stringify(snapshot));
            }
        } catch (_) {}
    };

    const getAttribution = () => {
        if (!consentGranted) return { first: {}, last: {} };
        let first = {}, last = {};
        try { first = JSON.parse(localStorage.getItem("i99_first_touch") || "{}"); } catch (_) {}
        try { last = JSON.parse(sessionStorage.getItem("i99_last_touch") || "{}"); } catch (_) {}
        return { first, last };
    };

    const generateLeadId = (division) => {
        const prefix = (division || "gen").slice(0, 3).toUpperCase();
        const ts = Date.now().toString(36).toUpperCase();
        const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
        return `L99-${prefix}-${ts}-${rand}`;
    };

    // -----------------------------------------------------------------------
    // 4. CENTRALIZED DEDUPLICATED EVENT DISPATCHER (Strict Allowlist Only)
    // -----------------------------------------------------------------------
    const recentEvents = new Map();
    const sessionOnceKeys = new Set();
    let pageViewSent = false;

    const sendCleanPageView = () => {
        if (!STRICT_CONSENT || !consentGranted || pageViewSent) return;
        pageViewSent = true;
        if (typeof window.gtag === "function") {
            const cleanUrl = window.location.origin + window.location.pathname;
            const cfg = {
                page_location: cleanUrl,
                page_path: window.location.pathname,
                page_title: document.title,
                allow_google_signals: false,
                allow_ad_personalization_signals: false
            };
            if (isTestTraffic()) {
                cfg.traffic_type = "internal_test";
                cfg.debug_mode = true;
            }
            window.gtag("event", "page_view", cfg);
        }
    };

    const track = (eventName, rawParams, opts) => {
        if (!consentGranted || !eventName) return false;
        const options = opts || {};

        // Never emit client-side `purchase` events (must be server-verified only!)
        if (eventName === "purchase" && !options.serverConfirmed) return false;

        // Suppress production conversion events during local/automated tests
        const testEnv = isTestTraffic();
        if (testEnv && (eventName === "generate_lead" || eventName === "purchase")) {
            return false;
        }

        if (options.onceKey) {
            const sk = `${eventName}:${options.onceKey}`;
            if (sessionOnceKeys.has(sk)) return false;
            try {
                if (options.persistSession && sessionStorage.getItem(`i99_ev_${sk}`)) return false;
                if (options.persistSession) sessionStorage.setItem(`i99_ev_${sk}`, "1");
            } catch (_) {}
            sessionOnceKeys.add(sk);
        }

        const dedupKey = `${eventName}:${options.dedupKey || ""}`;
        const now = Date.now();
        const prev = recentEvents.get(dedupKey);
        if (prev && (now - prev) < (options.cooldownMs || CONFIG.CLICK_DEDUP_MS)) {
            return false;
        }
        recentEvents.set(dedupKey, now);

        const attr = getAttribution();
        const activeAttr = attr.last.utm_source ? attr.last : attr.first;

        const payload = sanitizeParams(Object.assign(
            {
                division: getDivision(),
                page_language: getPageLanguage(),
                device_category: getDeviceCategory(),
                acq_source: activeAttr.utm_source || "direct",
                acq_medium: activeAttr.utm_medium || "none",
                acq_campaign: activeAttr.utm_campaign || "(none)",
                first_landing_page: attr.first.landing_page || window.location.pathname
            },
            rawParams || {}
        ));

        if (testEnv) {
            payload.traffic_type = "internal_test";
            payload.debug_mode = true;
        } else if (DEBUG_MODE) {
            payload.debug_mode = true;
        }

        if (typeof window.gtag === "function") {
            window.gtag("event", eventName, payload);
        }

        if (typeof window.clarity === "function") {
            try {
                window.clarity("event", eventName);
                if (payload.division) window.clarity("set", "division", payload.division);
                if (payload.item_id) window.clarity("set", "item_id", payload.item_id);
            } catch (_) {}
        }

        return true;
    };

    // -----------------------------------------------------------------------
    // 5. CRM-READY FORM ENRICHMENT (Skipped on custom privacy-isolated forms)
    // -----------------------------------------------------------------------
    const setHiddenField = (form, name, value) => {
        let inp = form.querySelector(`input[name="${name}"]`);
        if (!inp) {
            inp = document.createElement("input");
            inp.type = "hidden";
            inp.name = name;
            form.appendChild(inp);
        }
        inp.value = value;
    };

    const prepareFormForSubmission = (form) => {
        if (!form || form.getAttribute("data-analytics-custom") === "true") {
            return { leadId: generateLeadId(getDivision()), clientId: "" };
        }
        const div = getDivision();
        const leadId = generateLeadId(div);
        const clientId = getGAClientId();
        const { first, last } = getAttribution();

        setHiddenField(form, "lead_id", leadId);
        setHiddenField(form, "ga_client_id", clientId || "unavailable");
        setHiddenField(form, "page_language", getPageLanguage());
        setHiddenField(form, "device_category", getDeviceCategory());
        setHiddenField(form, "division", div);
        setHiddenField(
            form,
            "attribution_first_touch",
            `source=${first.utm_source || "direct"} | medium=${first.utm_medium || "none"} | campaign=${first.utm_campaign || "(none)"} | landing=${first.landing_page || "/"} | ref=${first.referrer_host || "direct"}`
        );
        setHiddenField(
            form,
            "attribution_last_touch",
            `source=${last.utm_source || "direct"} | medium=${last.utm_medium || "none"} | campaign=${last.utm_campaign || "(none)"} | landing=${last.landing_page || "/"} | ref=${last.referrer_host || "direct"}`
        );
        return { leadId, clientId };
    };

    // -----------------------------------------------------------------------
    // 6. COMMERCIAL PRODUCT CATALOG & DOM INTERACTION LISTENERS
    // -----------------------------------------------------------------------
    const extractProductMeta = (el) => {
        const card = el && el.closest ? el.closest("[data-product-id]") : null;
        if (!card) return null;
        const priceNum = Number(card.getAttribute("data-product-price"));
        const meta = {
            item_id: card.getAttribute("data-product-id") || "",
            item_name: card.getAttribute("data-product-name") || "",
            item_category: card.getAttribute("data-product-family") || "tech_products",
            currency: "SAR"
        };
        if (Number.isFinite(priceNum) && priceNum > 0) meta.value = priceNum;
        return meta;
    };

    const trackProductCatalogList = () => {
        if (!consentGranted) return;
        const cards = Array.from(document.querySelectorAll("[data-product-id]"));
        if (!cards.length) return;
        const items = cards.map((card) => {
            const p = Number(card.getAttribute("data-product-price"));
            const it = {
                item_id: card.getAttribute("data-product-id"),
                item_name: card.getAttribute("data-product-name"),
                item_category: card.getAttribute("data-product-family") || "tech_products",
                currency: "SAR"
            };
            if (Number.isFinite(p) && p > 0) it.price = p;
            return it;
        });
        track(
            "view_item_list",
            {
                item_list_id: "i99_tech_products_catalog",
                item_list_name: "99_tech_products",
                items
            },
            { onceKey: "tech_products_catalog" }
        );
    };

    const detectPlacement = (el) => {
        if (!el || !el.closest) return "body";
        if (el.closest("header, .cinema-header, .site-header, .portal-header, .guide-header, .prod-header")) return "header";
        if (el.closest("footer, .cinema-footer, .site-footer, .portal-footer, .guide-footer, .prod-footer")) return "footer";
        if (el.closest("#media-estimator")) return "estimator";
        if (el.closest("#act-slate, #tech-contact")) return "contact_section";
        if (el.closest("#act-theater, .hero-section, .prod-hero")) return "hero";
        if (el.closest("#act-director, #tech-capabilities")) return "services_section";
        if (el.closest("#act-synergy")) return "synergy_section";
        if (el.closest(".guide-cta-box")) return "guide_cta";
        return "body";
    };

    const bindListeners = () => {
        document.querySelectorAll("form").forEach((form) => {
            if (form.getAttribute("data-analytics-custom") === "true") return;
            prepareFormForSubmission(form);
            const onFormStart = () => {
                const formId = form.id || "inquiry_form";
                track(
                    "inquiry_form_start",
                    {
                        form_id: formId,
                        form_name: formId === "media-form" ? "99_media_production_brief" : "99_tech_project_inquiry",
                        form_destination: "web3forms_crm"
                    },
                    { onceKey: formId }
                );
            };
            form.addEventListener("input", onFormStart, { once: true, passive: true });
        });

        document.addEventListener("click", (e) => {
            const target = e.target;
            if (!target || !target.closest) return;

            const link = target.closest("a");
            if (link) {
                const rawHref = link.getAttribute("href") || "";
                const placement = detectPlacement(link);
                const ctaType = link.getAttribute("data-cta-type") || "";
                const prodMeta = extractProductMeta(link);

                // Dedicated Commercial Product Funnel CTAs on /tech/products/
                if (prodMeta && ctaType === "paylink_checkout") {
                    track(
                        "select_item",
                        Object.assign({}, prodMeta, { cta_type: "paylink_checkout", placement }),
                        { dedupKey: `sel_${prodMeta.item_id}` }
                    );
                    track(
                        "begin_checkout",
                        Object.assign({}, prodMeta, {
                            payment_provider: "paylink",
                            cta_type: "paylink_checkout",
                            placement,
                            items: [{ item_id: prodMeta.item_id, item_name: prodMeta.item_name, item_category: prodMeta.item_category, price: prodMeta.value, quantity: 1 }]
                        }),
                        { dedupKey: `chk_${prodMeta.item_id}` }
                    );
                    return;
                }

                if (prodMeta && ctaType === "quote_request") {
                    track(
                        "select_item",
                        Object.assign({}, prodMeta, { cta_type: "quote_request", placement }),
                        { dedupKey: `sel_${prodMeta.item_id}` }
                    );
                    track(
                        "request_quote",
                        Object.assign({}, prodMeta, { quote_channel: "email_quote", cta_type: "quote_request", placement }),
                        { dedupKey: `req_${prodMeta.item_id}` }
                    );
                    return;
                }

                if (rawHref.includes("wa.me/")) {
                    const isEstimatorWa = link.id === "est-wa-btn";
                    track("contact_whatsapp", { contact_method: "whatsapp", placement, from_estimator: isEstimatorWa }, { dedupKey: `wa_${placement}` });
                    if (isEstimatorWa) {
                        track("quote_request", { quote_channel: "whatsapp_estimator", placement: "estimator" }, { dedupKey: "quote_wa" });
                    }
                    return;
                }

                if (rawHref.startsWith("tel:")) {
                    track("contact_phone", { contact_method: "phone", placement }, { dedupKey: `tel_${placement}` });
                    return;
                }

                if (rawHref.startsWith("mailto:")) {
                    track("contact_email", { contact_method: "email", placement }, { dedupKey: `mail_${placement}` });
                    return;
                }

                try {
                    const resolved = new URL(rawHref, window.location.href);
                    if (resolved.pathname.toLowerCase().endsWith(".pdf")) {
                        const fileName = resolved.pathname.split("/").pop() || "99-Profile-final.pdf";
                        track("profile_download", { file_name: fileName, file_extension: "pdf", link_domain: resolved.hostname, placement }, { dedupKey: `pdf_${fileName}_${placement}` });
                        return;
                    }
                } catch (_) {}

                if (link.classList.contains("doorway")) {
                    track("select_content", { content_type: "division_doorway", item_id: link.getAttribute("data-world") || "doorway" }, { dedupKey: `door_${rawHref}` });
                    return;
                }

                if (link.id === "brief-cta") {
                    track("quote_request", { quote_channel: "discipline_cta", placement: "services_section" }, { dedupKey: "discipline_cta" });
                    return;
                }
            }

            const serviceTab = target.closest(".dir-row, .cap-tab, .service-tab");
            if (serviceTab) {
                const svcId = serviceTab.getAttribute("data-scene") || serviceTab.getAttribute("data-cap") || serviceTab.getAttribute("data-tab") || "service_item";
                track("view_item", { item_category: "service_discipline", item_id: svcId }, { onceKey: `svc_${svcId}` });
                return;
            }

            const estChip = target.closest(".est-chip");
            if (estChip) {
                track("select_content", { content_type: "quote_estimator_option", item_id: estChip.getAttribute("data-val") || "option" }, { onceKey: "estimator_started" });
                return;
            }

            const estFillBtn = target.closest("#est-fill-btn");
            if (estFillBtn) {
                track("quote_request", { quote_channel: "form_prefill_estimator", placement: "estimator" }, { dedupKey: "quote_prefill" });
            }
        }, { passive: true });

        // Product card visibility tracking (stable product IDs)
        if ("IntersectionObserver" in window) {
            const productCards = Array.from(document.querySelectorAll("[data-product-id]"));
            if (productCards.length) {
                const pio = new IntersectionObserver((entries, observer) => {
                    entries.forEach((entry) => {
                        if (!entry.isIntersecting || !consentGranted) return;
                        const meta = extractProductMeta(entry.target);
                        if (meta && meta.item_id) {
                            track("view_item", meta, { onceKey: `prod_${meta.item_id}` });
                        }
                        observer.unobserve(entry.target);
                    });
                }, { threshold: 0.35 });
                productCards.forEach((c) => pio.observe(c));
            }

            const sectionTargets = [
                { selector: "#media-partners", type: "portfolio_partners", id: "media_partners_gallery" },
                { selector: "#act-director", type: "services_showcase", id: "media_5_disciplines" },
                { selector: "#act-reel", type: "workflow_showcase", id: "media_35mm_workflow" },
                { selector: "#media-estimator", type: "quote_estimator", id: "media_30s_estimator" },
                { selector: "#tech-works", type: "portfolio_systems", id: "tech_flagship_systems" },
                { selector: "#tech-capabilities", type: "services_showcase", id: "tech_5_capabilities" }
            ];
            const io = new IntersectionObserver((entries, observer) => {
                entries.forEach((entry) => {
                    if (!entry.isIntersecting || !consentGranted) return;
                    const cfg = sectionTargets.find((s) => entry.target.matches(s.selector));
                    if (cfg) {
                        track("view_item", { item_category: cfg.type, item_id: cfg.id }, { onceKey: `sec_${cfg.id}` });
                    }
                    observer.unobserve(entry.target);
                });
            }, { threshold: 0.35 });

            sectionTargets.forEach((cfg) => {
                const el = document.querySelector(cfg.selector);
                if (el) io.observe(el);
            });
        }

        if (window.location.pathname.startsWith("/insights/") && window.location.pathname !== "/insights/") {
            const slug = window.location.pathname.replace(/^\/insights\/|\/$/g, "");
            track("view_item", { item_category: "authority_guide", item_id: slug }, { onceKey: `guide_${slug}` });
        }

        if (consentGranted) {
            trackProductCatalogList();
        }
    };

    // -----------------------------------------------------------------------
    // 7. IDLE-DEFERRED CLARITY LOADER (ONLY AFTER EXPLICIT CONSENT!)
    // -----------------------------------------------------------------------
    let clarityLoaded = false;
    const scheduleClarityLoad = () => {
        if (clarityLoaded || !consentGranted || !CONFIG.CLARITY_ID || isTestTraffic()) return;
        if (document.querySelector('script[src*="clarity.ms/tag/"]')) {
            clarityLoaded = true;
            return;
        }
        clarityLoaded = true;
        const load = () => {
            if (!consentGranted) return;
            (function (c, l, a, r, i, t, y) {
                c[a] = c[a] || function () { (c[a].q = c[a].q || []).push(arguments); };
                t = l.createElement(r); t.async = 1; t.src = "https://www.clarity.ms/tag/" + i;
                y = l.getElementsByTagName(r)[0]; y.parentNode.insertBefore(t, y);
            })(window, document, "clarity", "script", CONFIG.CLARITY_ID);
        };
        const sched = window.requestIdleCallback || ((fn) => setTimeout(fn, 1400));
        sched(load);
    };

    // -----------------------------------------------------------------------
    // 8. PUBLIC API
    // -----------------------------------------------------------------------
    window.i99Analytics = {
        version: "3.0.0",
        strictConsent: STRICT_CONSENT,
        debug: DEBUG_MODE,
        isTestTraffic,
        prepareFormForSubmission,
        getAttribution,
        getGAClientId,
        setConsent: applyConsentState,
        hasConsent: () => consentGranted,
        getConsentDecision: () => consentDecision,
        trackEvent: track,

        // MUST be called ONLY AFTER backend confirms HTTP 200/201!
        trackLeadConfirmed: ({ formId, division, scope, leadId, itemId, value }) => {
            const lid = leadId || generateLeadId(division || getDivision());
            const params = {
                lead_id: lid,
                form_id: formId || "inquiry_form",
                division: division || getDivision(),
                service_category: scope || "general_inquiry",
                lead_channel: "website_form",
                currency: "SAR"
            };
            if (itemId) params.item_id = itemId;
            if (typeof value === "number" && Number.isFinite(value) && value > 0) params.value = value;
            track("generate_lead", params, { onceKey: `lead_${lid}`, serverConfirmed: true });
            return lid;
        }
    };

    if (consentGranted) {
        ensureGtagLoaded();
        captureAttribution();
        sendCleanPageView();
        scheduleClarityLoad();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", bindListeners);
    } else {
        bindListeners();
    }
})();
