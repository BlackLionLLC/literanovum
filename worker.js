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

    // 2A. Handle server-side dictionary & Amharic gloss API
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

        // 2A-2. Contextual "Ask the Text" Reading Companion API
    if (url.pathname === "/api/ask" && request.method === "POST") {
      try {
        const { question, bookTitle, passageText, history } = await request.json();
        const cleanQ = String(question || "").trim().slice(0, 400);
        const cleanTitle = String(bookTitle || "").trim().slice(0, 120);
        const cleanPassage = String(passageText || "").trim().slice(0, 3500);

        if (!cleanQ) {
          return Response.json({ error: "Missing question" }, { status: 400 });
        }
        if (!env.GEMINI_API_KEY) {
          return Response.json({ error: "API key not configured" }, { status: 500 });
        }

        const recentTurns = Array.isArray(history)
          ? history.slice(-4).map((m) => `${m.role === "user" ? "Student" : "Tutor"}: ${String(m.text || "").slice(0, 300)}`).join("\n")
          : "";

        const systemPrompt = `You are a warm, encouraging reading companion helping a student understand "${cleanTitle}".
Base your answer on this passage:
"""
${cleanPassage}
"""
Rules:
- Keep answers concise (2 to 4 short sentences), clear, and encouraging.
- Help the student think about the text without judging or lecturing.
- If the student asks in Amharic or asks for Amharic, respond naturally in Amharic alongside simple English.
${recentTurns ? `\nRecent conversation:\n${recentTurns}` : ""}`;

        const apiHost = ["generativelanguage", "googleapis", "com"].join(".");
        const endpoint = `https://${apiHost}/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${env.GEMINI_API_KEY}`;

        const geminiRes = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `${systemPrompt}\n\nStudent question: ${cleanQ}` }] }]
          })
        });

        if (!geminiRes.ok) {
          return Response.json({ error: "AI companion unavailable" }, { status: 502 });
        }

        const data = await geminiRes.json();
        const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || "Let's look closely at that sentence together—what part stood out to you?";

        return Response.json({ reply: reply.trim() });
      } catch (err) {
        return Response.json({ error: "Ask request failed" }, { status: 502 });
      }
    }

    
    // 2B. Server-side WebGazer & Read-Aloud Prosody interpretation
    if (url.pathname === "/api/telemetry" && request.method === "POST") {
      try {
        const payload = await request.json();

        // Score Read-Aloud Prosody Check-In
        if (payload.voiceProbe) {
          const v = payload.voiceProbe;
          const durationSec = Math.max(1, Number(v.durationSec || 1));
          const activeSpeechSec = Number(v.activeSpeechSec || 0);
          const syllables = Number(v.syllablePeaks || 0);
          const longStalls = Number(v.longStalls || 0);
          const wordCount = Number(v.wordCount || 58);

          const phonationRatio = Number((activeSpeechSec / durationSec).toFixed(2));
          const syllablesPerSec = Number((syllables / durationSec).toFixed(2));
          const prosodyAdjustedWpm = Math.round(((wordCount / durationSec) * 60) * Math.min(1, phonationRatio + 0.25));

          let fluencyBand = "Developing";
          if (phonationRatio < 0.30) fluencyBand = "Low Audio / Retry";
          else if (longStalls <= 2 && syllablesPerSec >= 2.2) fluencyBand = "Fluent Prosody";
          else if (longStalls <= 5 && syllablesPerSec >= 1.5) fluencyBand = "Progressing";

          return Response.json({
            type: "voice_prosody",
            phonationRatio,
            syllablesPerSec,
            longStalls,
            prosodyAdjustedWpm,
            fluencyBand
          });
        }

        // Score WebGazer Check-In
        const g = payload.gazeProbe || {};
        const samples = Number(g.samples || 0);
        const onText = Number(g.onTextSamples || 0);
        const sweeps = Number(g.forwardSweeps || 0);
        const regressions = Number(g.regressions || 0);
        const lineReturns = Number(g.lineReturns || 0);
        const durationSec = Math.max(1, Number(g.durationSec || 1));
        const wordCount = Number(g.wordCount || 62);

        const onTextRatio = samples > 0 ? Number((onText / samples).toFixed(2)) : 0;
        const regressionSweepRatio = sweeps > 0 ? Number((regressions / sweeps).toFixed(2)) : 0;
        const rawWpm = (wordCount / durationSec) * 60;
        const gazeVerifiedWpm = Math.round(rawWpm * Math.max(0.25, onTextRatio));

        let validityFlag = "valid";
        if (samples < 15 || onTextRatio < 0.55) validityFlag = "low_attention_or_lighting";
        else if (durationSec < 8 && lineReturns === 0) validityFlag = "rapid_skim";

        let fluencyBand = "Developing";
        if (validityFlag !== "valid") fluencyBand = "Recalibrate / Retry";
        else if (regressionSweepRatio <= 0.22 && gazeVerifiedWpm >= 110) fluencyBand = "Fluent";
        else if (regressionSweepRatio <= 0.35 && gazeVerifiedWpm >= 75) fluencyBand = "Progressing";

        return Response.json({
          type: "gaze_fluency",
          validityFlag,
          onTextRatio,
          regressionSweepRatio,
          lineReturns,
          gazeVerifiedWpm,
          fluencyBand
        });
      } catch (err) {
        return Response.json({ error: "Telemetry interpretation failed" }, { status: 400 });
      }
    }
    
    // 2C. Private Hybrid KV + R2 Library Endpoint (/api/books)
    if (url.pathname === "/api/books" && (request.method === "GET" || request.method === "POST")) {
      try {
        const allowedTiers = ["tier0", "tier1", "tier2"];
        let lookupKey = "";

        if (request.method === "GET") {
          const tier = url.searchParams.get("tier") || "tier0";
          const book = url.searchParams.get("book");
          const ch = url.searchParams.get("ch");
          const safeTier = allowedTiers.includes(tier) ? tier : "tier0";

          if (book && ch) {
            const cleanKey = `chapter:${safeTier}:${book}:${ch}`;
            if (!/^chapter:tier[0-2]:[a-z0-9_]+:[0-9]{2,3}$/i.test(cleanKey)) {
              return Response.json({ error: "Invalid chapter key" }, { status: 400 });
            }
            lookupKey = cleanKey;
          } else {
            lookupKey = `catalog:${safeTier}`;
          }
        } else {
          const { action, tier, key } = await request.json();
          if (action === "catalog") {
            const safeTier = allowedTiers.includes(tier) ? tier : "tier0";
            lookupKey = `catalog:${safeTier}`;
          } else if (action === "chapter") {
            const cleanKey = String(key || "").trim();
            if (!/^chapter:tier[0-2]:[a-z0-9_]+:[0-9]{2,3}$/i.test(cleanKey)) {
              return Response.json({ error: "Invalid chapter key" }, { status: 400 });
            }
            lookupKey = cleanKey;
          } else {
            return Response.json({ error: "Invalid action" }, { status: 400 });
          }
        }

        // 1. Check Workers KV first (fast edge cache)
        let rawJson = env.BOOKS_KV ? await env.BOOKS_KV.get(lookupKey) : null;

        // 2. Fallback to Cloudflare R2 automatically if bound later
        if (!rawJson && env.BOOKS_R2) {
          const r2Path = lookupKey.replace(/:/g, "/") + ".json";
          const r2Obj = await env.BOOKS_R2.get(r2Path);
          if (r2Obj) rawJson = await r2Obj.text();
        }

        if (!rawJson) {
          return Response.json({ error: "Not found", key: lookupKey }, { status: 404 });
        }

        return new Response(rawJson, {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err) {
        return Response.json({ error: "Library lookup failed" }, { status: 500 });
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
