// Loaded only by a configured Pages build. Keep previews, local copies and
// other projects on the same GitHub Pages host out of the calculator stream.
(() => {
    if (location.origin !== 'https://yxrmz.github.io' ||
        !['/xrt/', '/xrt/index.html'].includes(location.pathname)) return;

    const id = document.currentScript.dataset.measurementId;
    const key = 'xrtReflectivity.analytics.' + id;
    const notice = document.getElementById('analytics');
    const settings = document.getElementById('analyticsSettings');
    const allow = document.getElementById('allowAnalytics');
    const decline = document.getElementById('declineAnalytics');
    let started = false;

    function apply(choice) {
        const enabled = choice === 'allow';
        notice.hidden = enabled || choice === 'decline';
        settings.hidden = !notice.hidden;
        window['ga-disable-' + id] = !enabled;
        if (!enabled || started) return;
        started = true;

        // Queue one configuration per document. Strip query strings and
        // view fragments, and keep only the referring site's origin.
        window.dataLayer = window.dataLayer || [];
        function gtag() { window.dataLayer.push(arguments); }
        gtag('consent', 'default', {
            analytics_storage:'granted', ad_storage:'denied',
            ad_user_data:'denied', ad_personalization:'denied'
        });
        gtag('js', new Date());
        gtag('config', id, {
            page_location:location.origin + '/xrt/',
            page_referrer:document.referrer ? new URL(document.referrer).origin : '',
            cookie_path:'/xrt/', cookie_domain:'none',
            allow_google_signals:false, allow_ad_personalization_signals:false
        });
        const tag = document.createElement('script');
        tag.async = true;
        tag.referrerPolicy = 'no-referrer';
        tag.src = 'https://www.googletagmanager.com/gtag/js?id=' + id;
        document.head.append(tag);
    }

    // If storage is unavailable, the choice applies only to this page.
    function choose(choice) {
        try { localStorage.setItem(key, choice); } catch {}
        apply(choice);
    }
    allow.onclick = () => choose('allow');
    decline.onclick = () => choose('decline');
    settings.onclick = () => {
        notice.hidden = false;
        decline.focus();
    };
    window.addEventListener('storage', event => {
        if (event.key === key || event.key === null) apply(event.newValue);
    });
    let choice;
    try { choice = localStorage.getItem(key); } catch {}
    apply(choice);
})();
