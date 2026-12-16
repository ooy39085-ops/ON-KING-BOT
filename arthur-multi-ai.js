"use strict";

// ARTHUR FREE-ONLY provider router.
// Never falls back to Gemini, paid models, or paid provider routes.
const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_FREE_MODEL = "openrouter/free";
const CLOUDFLARE_TEXT_MODEL = "@cf/google/gemma-4-26b-a4b-it";

function providerError(message, status, provider) {
  const error = new Error(message || "Free AI provider unavailable");
  error.status = Number(status || 0);
  error.provider = provider;
  return error;
}

function toMessages(history, userText, systemInstruction) {
  const messages = [{ role: "system", content: String(systemInstruction || "") }];
  for (const item of Array.isArray(history) ? history : []) {
    if (!item || !["user", "assistant"].includes(item.role)) continue;
    const content = String(item.content || "").trim();
    if (content) messages.push({ role: item.role, content: content.slice(0, 5000) });
  }
  messages.push({ role: "user", content: String(userText || "").slice(0, 4000) });
  return messages;
}

function createArthurMultiAI(options = {}) {
  const openRouterKey = String(options.openRouterKey || process.env.OPENROUTER_API_KEY || "").trim();
  const cloudflareAccountId = String(options.cloudflareAccountId || process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  const cloudflareToken = String(options.cloudflareToken || process.env.CLOUDFLARE_API_TOKEN || "").trim();
  // Explicit switch prevents accidental Workers Paid overage billing.
  const cloudflareFreePlanConfirmed =
    String(options.cloudflareFreePlanConfirmed || process.env.ARTHUR_CLOUDFLARE_FREE_PLAN_CONFIRMED || "").trim().toUpperCase() === "YES";
  const cloudflareEnabled = Boolean(cloudflareFreePlanConfirmed && cloudflareAccountId && cloudflareToken);

  async function callOpenRouter(messages) {
    const response = await fetch(OPENROUTER_ENDPOINT, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + openRouterKey,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://on-king-website.onking-1510.workers.dev",
        "X-Title": "ON KING COMMUNITY - ARTHUR"
      },
      body: JSON.stringify({
        model: OPENROUTER_FREE_MODEL,
        messages,
        max_tokens: 700,
        temperature: 0.7
      }),
      signal: AbortSignal.timeout(45000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw providerError(
        payload && payload.error && payload.error.message
          ? payload.error.message
          : "OpenRouter free route returned " + response.status,
        response.status,
        "OpenRouter Free"
      );
    }
    const answer = String(payload?.choices?.[0]?.message?.content || "").trim();
    if (!answer) throw providerError("OpenRouter free model returned an empty response", 502, "OpenRouter Free");
    return { answer, provider: "OpenRouter Free", model: payload?.model || OPENROUTER_FREE_MODEL };
  }

  async function callCloudflare(messages) {
    const endpoint =
      "https://api.cloudflare.com/client/v4/accounts/" +
      encodeURIComponent(cloudflareAccountId) +
      "/ai/run/@cf/google/gemma-4-26b-a4b-it";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + cloudflareToken,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ messages, max_tokens: 700 }),
      signal: AbortSignal.timeout(45000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.success === false) {
      throw providerError(
        payload?.errors?.[0]?.message || "Cloudflare Workers AI returned " + response.status,
        response.status || 502,
        "Cloudflare Workers AI Free"
      );
    }
    const answer = String(
      payload?.result?.response ||
      payload?.result?.choices?.[0]?.message?.content ||
      ""
    ).trim();
    if (!answer) throw providerError("Cloudflare Workers AI returned an empty response", 502, "Cloudflare Workers AI Free");
    return { answer, provider: "Cloudflare Workers AI Free", model: CLOUDFLARE_TEXT_MODEL };
  }

  function providers() {
    const list = [];
    if (openRouterKey) list.push({ name: "OpenRouter Free", enabled: true });
    if (cloudflareEnabled) list.push({ name: "Cloudflare Workers AI Free", enabled: true });
    return list;
  }

  async function generate({ history, userText, systemInstruction }) {
    const messages = toMessages(history, userText, systemInstruction);
    const attempts = [];
    if (openRouterKey) {
      try { return await callOpenRouter(messages); }
      catch (error) { attempts.push(error); }
    }
    if (cloudflareEnabled) {
      try { return await callCloudflare(messages); }
      catch (error) { attempts.push(error); }
    }
    const exhausted = attempts.some(error => error.status === 429);
    const detail = attempts.map(error => error.message).filter(Boolean).join(" | ");
    const error = providerError(
      exhausted
        ? "โควตา AI ฟรีเต็มหรือผู้ให้บริการฟรีไม่พร้อม กรุณารอให้โควตารีเซ็ตครับ"
        : detail || "ยังไม่ได้ตั้งค่าผู้ให้บริการ AI ฟรีของ Arthur",
      exhausted ? 429 : (attempts[attempts.length - 1]?.status || 503),
      "ARTHUR FREE ROUTER"
    );
    error.code = attempts.length ? "FREE_AI_UNAVAILABLE" : "NO_FREE_PROVIDER";
    throw error;
  }

  return {
    generate,
    hasProvider() { return providers().length > 0; },
    getStatus() {
      return {
        freeOnly: true,
        providers: providers(),
        openRouterFreeEnabled: Boolean(openRouterKey),
        cloudflareFreeEnabled: cloudflareEnabled
      };
    }
  };
}

module.exports = { createArthurMultiAI };
