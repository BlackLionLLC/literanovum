export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. Check for valid private pilot cookie (if SITE_PASSWORD is configured)
    if (env.SITE_PASSWORD) {
      const cookieHeader = request.headers.get("Cookie") || "";
      const expectedToken = btoa(env.SITE_PASSWORD);
      const isAuthorized = cookieHeader.includes(`ln_pilot_auth=${expectedToken}`);

      // Handle login form submission
      if (url.pathname === "/__pilot_login" && request.method === "POST") {
        const formData = await request.formData();
        const submitted = String(formData.get("passcode") || "");
        if (submitted === env.SITE_PASSWORD) {
          return new Response(null, {
            status: 302,
            headers: {
              "Location": "/",
              "Set-Cookie": `ln_pilot_auth=${expectedToken}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800`
            }
          });
        }
        return new Response(renderGatePage("Incorrect access code."), {
          status: 401,
          headers: { "Content-Type": "text/html; charset=utf-8" }
        });
      }

      // Block unauthenticated access to all pages and APIs
      if (!isAuthorized) {
        return new Response(renderGatePage(), {
          status: 401,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "X-Robots-Tag": "noindex, nofollow"
          }
        });
      }
    }

    // 2. Handle server-side dictionary & Amharic gloss API
    if (url.pathname === "/api/lookup" && request.method === "POST") {
      try {
        const { word, sentence } = await request.json();
        const cleanWord = String(word || "").trim().slice(0, 40);
        const cleanContext = String(sentence || "").trim().slice(0, 300);

        if (!cleanWord) {
          return Response.json({ error: "Missing word" }, { status: 400 });
        }
        if (!env.GEMINI_API_KEY) {
          return Response.json({ error: "API key not configured" }, { status: 500 });
        }

        const prompt = `Define the English word "${cleanWord}" as used in this context: "${cleanContext}".
Reply strictly in valid JSON with two keys:
- "definition": a clear, student-friendly 1-sentence definition in simple English.
- "amharic": the natural Amharic translation/gloss for this context.`;

        const apiHost = ["generativelanguage", "googleapis", "com"].join(".");
        const endpoint = `https://${apiHost}/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${env.GEMINI_API_KEY}`;

        const geminiRes = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json" }
          })
        });

        if (!geminiRes.ok) {
          const errDetail = await geminiRes.text();
          return Response.json({ error: "Gemini API error", detail: errDetail }, { status: 502 });
        }

        const data = await geminiRes.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
        const parsed = JSON.parse(rawText);

        return Response.json({
          word: cleanWord,
          definition: parsed.definition || "Definition unavailable.",
          amharic: parsed.amharic || ""
        });
      } catch (err) {
        return Response.json({ error: "Lookup failed", message: err.message }, { status: 502 });
      }
    }

    // 3. Serve index.html, reader.html, and dashboard.html to authorized users
    const assetResponse = await env.ASSETS.fetch(request);
    const headers = new Headers(assetResponse.headers);
    headers.set("X-Robots-Tag", "noindex, nofollow");
    return new Response(assetResponse.body, {
      status: assetResponse.status,
      headers
    });
  }
};

function renderGatePage(errorMsg = "") {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Restricted Pilot Preview</title>
  <style>
    body { font-family: -apple-system, sans-serif; background: #faf9f6; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; color: #1c242b; }
    .box { background: #fff; border: 1px solid #e4e7eb; border-radius: 8px; padding: 2rem; width: 100%; max-width: 360px; box-shadow: 0 4px 12px rgba(0,0,0,0.05); }
    h2 { font-family: Georgia, serif; font-size: 1.25rem; margin-bottom: 0.5rem; }
    p { font-size: 0.88rem; color: #52606d; margin-bottom: 1.25rem; }
    input { width: 100%; padding: 0.65rem; border: 1px solid #cbd5e1; border-radius: 6px; margin-bottom: 0.9rem; font-size: 0.95rem; box-sizing: border-box; }
    button { width: 100%; padding: 0.65rem; background: #1b4965; color: #fff; border: none; border-radius: 6px; font-weight: 600; cursor: pointer; }
    .err { color: #b91c1c; font-size: 0.85rem; margin-bottom: 0.75rem; }
  </style>
</head>
<body>
  <div class="box">
    <h2>Private Pilot Environment</h2>
    <p>Enter your access code to continue.</p>
    ${errorMsg ? `<div class="err">${errorMsg}</div>` : ""}
    <form method="POST" action="/__pilot_login">
      <input type="password" name="passcode" placeholder="Access code" required autofocus />
      <button type="submit">Enter</button>
    </form>
  </div>
</body>
</html>`;
}
