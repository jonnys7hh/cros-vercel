// Cloudflare Worker — minimal CORS proxy
// Usage: https://<worker-domain>/?<encoded-target-url>
// Example: https://cors.example/?https://example.com/api/data
// Optional: send header "x-cors-headers" with JSON string to add headers to proxied request.

// Config: regexp lists (strings used with String.match)
const blacklistUrls = [];          // regexp list for blocked target URLs (e.g. ["^https?://bad\\.site"])
const whitelistOrigins = [".*"];   // regexp list for allowed Origin headers (e.g. ["^https?://my\\.site$"])

function isListedInWhitelist(uri, listing) {
  if (typeof uri !== "string" || uri === null) return true; // allow null/absent origins by default
  for (const pattern of listing) {
    try {
      if (uri.match(pattern)) return true;
    } catch (e) {
      // ignore malformed patterns
    }
  }
  return false;
}

addEventListener("fetch", event => {
  event.respondWith((async () => {
    const req = event.request;
    const isPreflight = req.method === "OPTIONS";
    const url = new URL(req.url);
    // target is everything after the "?" — decode once
    const targetUrl = url.search ? decodeURIComponent(url.search.slice(1)) : "";

    const originHeader = req.headers.get("Origin");
    const clientIp = req.headers.get("CF-Connecting-IP");

    // deny if target matches blacklist OR origin not permitted by whitelistOrigins
    if (!isListedInWhitelist(targetUrl, blacklistUrls) || !isListedInWhitelist(originHeader, whitelistOrigins)) {
      return new Response(
        `Create your own CORS proxy\nhttps://github.com/Zibri/cloudflare-cors-anywhere\n\nDonate: https://paypal.me/Zibri/5\n`,
        {
          status: 403,
          headers: { "Content-Type": "text/plain" }
        }
      );
    }

    // If no target provided, return a short info page
    if (!targetUrl) {
      const infoHeaders = new Headers();
      // Allow the requesting origin (or echo null)
      infoHeaders.set("Access-Control-Allow-Origin", originHeader || "*");
      return new Response(
        [
          "CLOUDFLARE-CORS-ANYWHERE",
          "",
          "Usage:",
          `${url.origin}/?https://example.com/path`,
          "",
          "Limits: none enforced by script (add your own limits)",
          originHeader ? `Origin: ${originHeader}` : "",
          `IP: ${clientIp || "unknown"}`,
          ""
        ].join("\n"),
        { status: 200, headers: infoHeaders }
      );
    }

    // Parse optional custom headers
    let customHeaders = req.headers.get("x-cors-headers");
    if (customHeaders) {
      try { customHeaders = JSON.parse(customHeaders); } catch (e) { customHeaders = null; }
    } else {
      customHeaders = null;
    }

    // Build proxied request headers: copy request headers but filter some internal ones
    const filteredHeaders = {};
    for (const [k, v] of req.headers.entries()) {
      if (
        k.match(/^origin$/i) || 
        k.match(/eferer/i) || 
        k.match(/^cf-/i) || 
        k.match(/^x-forw/i) || 
        k.match(/^x-cors-headers$/i)
      ) continue;
      filteredHeaders[k] = v;
    }
    if (customHeaders && typeof customHeaders === "object") {
      Object.assign(filteredHeaders, customHeaders);
    }

    // Create new Request object for fetch
    const proxiedRequest = new Request(targetUrl, {
      method: req.method,
      headers: filteredHeaders,
      body: (["GET", "HEAD"].includes(req.method) ? undefined : req.clone().body),
      redirect: "follow"
    });

    // Fetch target
    let fetched;
    try {
      fetched = await fetch(proxiedRequest);
    } catch (err) {
      return new Response("Error fetching target: " + err.toString(), { status: 502 });
    }

    // Build response headers and add CORS headers
    const responseHeaders = new Headers(fetched.headers);

    // Set Access-Control-Allow-Origin to the request's Origin (or "*")
    responseHeaders.set("Access-Control-Allow-Origin", originHeader || "*");

    if (isPreflight) {
      // For OPTIONS: echo requested method and headers
      const reqMethod = req.headers.get("access-control-request-method") || "GET,HEAD,POST,PUT,DELETE,OPTIONS";
      const reqHeaders = req.headers.get("access-control-request-headers");
      responseHeaders.set("Access-Control-Allow-Methods", reqMethod);
      if (reqHeaders) responseHeaders.set("Access-Control-Allow-Headers", reqHeaders);
      // remove X-Content-Type-Options to avoid blocked content-type handling, if present
      responseHeaders.delete("X-Content-Type-Options");
    }

    // Expose all headers to the client and include a copy of received headers
    const exposed = [];
    const allResponseHeaders = {};
    for (const [k, v] of fetched.headers.entries()) {
      exposed.push(k);
      allResponseHeaders[k] = v;
    }
    exposed.push("cors-received-headers");
    responseHeaders.set("Access-Control-Expose-Headers", exposed.join(","));
    responseHeaders.set("cors-received-headers", JSON.stringify(allResponseHeaders));

    // Build and return response
    const body = isPreflight ? null : await fetched.arrayBuffer();
    const init = {
      status: isPreflight ? 200 : fetched.status,
      statusText: isPreflight ? "OK" : fetched.statusText,
      headers: responseHeaders
    };
    return new Response(body, init);
  })());
});
