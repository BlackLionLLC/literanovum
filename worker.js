export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. Handle server-side dictionary & Amharic gloss API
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

    // 2. Serve index.html, reader.html, and all other static assets normally
    return env.ASSETS.fetch(request);
  }
};
