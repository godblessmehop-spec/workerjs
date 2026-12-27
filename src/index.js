const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const CATALOG = {
  1: { title: "Telegram Stars — 100 шт.", amount: "3.00", asset: "USDT", delivery: "auto" },
  2: { title: "Telegram Premium — 3 мес.", amount: "12.00", asset: "USDT", delivery: "auto" },
  3: { title: "Тестовый цифровой товар", amount: "6.00", asset: "USDT", delivery: "auto" },
  4: { title: "Обмен USDT", amount: "10.00", asset: "USDT", delivery: "manual" },
};

const DEFAULT_STOCK = {
  1: ["STARS-100-A1", "STARS-100-B2"],
  2: ["PREM-3M-KEY-1"],
  3: ["TEST-ITEM-KEY-1"],
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

async function verifySignature(rawBody, signature, token) {
  if (!signature || !token) return false;
  const enc = new TextEncoder();
  const secretHash = await crypto.subtle.digest("SHA-256", enc.encode(token));
  const key = await crypto.subtle.importKey(
    "raw",
    secretHash,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  const hex = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex === signature.toLowerCase();
}

async function sendTg(env, chatId, text) {
  if (!env.BOT_TOKEN || !chatId) return;
  await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === "/status" && request.method === "GET") {
      const val = env.SHOP_KV ? await env.SHOP_KV.get("online") : null;
      const online = val === null ? true : val === "true";
      return json({ online });
    }

    if (url.pathname === "/online" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      if (!env.ADMIN_KEY || body.key !== env.ADMIN_KEY) {
        return json({ error: "unauthorized" }, 401);
      }
      const online = Boolean(body.online);
      if (env.SHOP_KV) {
        await env.SHOP_KV.put("online", String(online));
      }
      return json({ ok: true, online });
    }

    if (url.pathname === "/create-invoice" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const product = CATALOG[body.productId];
      if (!product) return json({ error: "product_not_found" }, 404);

      const payload = JSON.stringify({
        productId: body.productId,
        tgUserId: body.tgUserId || null,
        username: body.username || null,
      });

      const resp = await fetch("https://pay.crypt.bot/api/createInvoice", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Crypto-Pay-API-Token": env.CRYPTO_PAY_TOKEN,
        },
        body: JSON.stringify({
          asset: product.asset,
          amount: product.amount,
          description: `${product.title} — findihousemarket`,
          payload,
          paid_btn_name: "callback",
          paid_btn_url: "https://t.me/crybarbiecry",
        }),
      });

      const data = await resp.json();
      if (!data.ok) return json({ error: "cryptobot_error", details: data }, 502);

      return json({
        invoiceId: data.result.invoice_id,
        payUrl: data.result.pay_url || data.result.bot_invoice_url,
      });
    }

    if (url.pathname === "/webhook/cryptobot" && request.method === "POST") {
      const rawBody = await request.text();
      const signature = request.headers.get("Crypto-Pay-API-Signature");
      const okSig = await verifySignature(rawBody, signature, env.CRYPTO_PAY_TOKEN);
      if (!okSig) return json({ error: "invalid_signature" }, 401);

      const update = JSON.parse(rawBody);
      if (update.update_type === "invoice_paid") {
        const inv = update.payload || {};
        let meta = {};
        try {
          meta = JSON.parse(inv.payload || "{}");
        } catch (_) {}

        const product = CATALOG[meta.productId];
        const title = product ? product.title : "Товар";

        let deliveryText = "Оплата прошла. Напишите @crybarbiecry для получения.";
        if (env.SHOP_KV && meta.productId) {
          const rawStock = await env.SHOP_KV.get(`stock_${meta.productId}`);
          const queue = rawStock ? JSON.parse(rawStock) : [...(DEFAULT_STOCK[meta.productId] || [])];
          if (queue.length > 0) {
            const item = queue.shift();
            await env.SHOP_KV.put(`stock_${meta.productId}`, JSON.stringify(queue));
            deliveryText = `Ваш товар (${title}): ${item}`;
          }
        } else if (meta.productId && DEFAULT_STOCK[meta.productId]?.length) {
          deliveryText = `Ваш товар (${title}): ${DEFAULT_STOCK[meta.productId][0]}`;
        }

        if (meta.tgUserId) {
          await sendTg(env, meta.tgUserId, `Оплата получена! ${deliveryText}`);
        }
        if (env.ADMIN_ID) {
          await sendTg(
            env,
            env.ADMIN_ID,
            `Оплачен #${inv.invoice_id}: ${title} (${inv.amount} ${inv.asset}) от @${meta.username || meta.tgUserId || "unknown"}`
          );
        }
      }

      return json({ ok: true });
    }

    return json({ error: "not_found" }, 404);
  },
};
