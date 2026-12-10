// Tiny demo shop for the CI recordings example. node server.mjs [port]
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? process.env.PORT ?? 4600);
const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Demo shop</title>
<style>
  body { font: 16px system-ui, sans-serif; margin: 0; background: #f6f7f9; color: #1d2430; }
  header { display: flex; justify-content: space-between; align-items: center; padding: 16px 32px; background: #fff; border-bottom: 1px solid #e3e6ea; }
  .cart { font-weight: 600; } .cart b { background: #1d2430; color: #fff; border-radius: 99px; padding: 2px 9px; margin-left: 6px; }
  main { display: grid; grid-template-columns: repeat(3, 240px); gap: 24px; padding: 40px 32px; }
  .card { background: #fff; border: 1px solid #e3e6ea; border-radius: 12px; padding: 20px; }
  .img { height: 120px; border-radius: 8px; margin-bottom: 14px; }
  button { margin-top: 12px; padding: 10px 16px; border: 0; border-radius: 8px; background: #2f6fed; color: #fff; font-weight: 600; cursor: pointer; }
  #toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); background: #1d2430; color: #fff; padding: 10px 18px; border-radius: 8px; display: none; }
</style></head>
<body>
<header><strong>Demo shop</strong><span class="cart">Cart <b data-testid="cart-count">0</b></span></header>
<main>
  ${[["Desk lamp", "19.00", "#f4c95d"], ["Notebook", "6.50", "#7cc4a4"], ["Mug", "11.00", "#e98a7a"]]
    .map(([name, price, color], i) => `<div class="card"><div class="img" style="background:${color}"></div><div>${name}</div><div>€ ${price}</div><button data-sku="sku-${i + 1}" data-price="${price}">Add to cart</button></div>`)
    .join("")}
</main>
<section style="padding:0 32px"><h3>Picked for you</h3><p id="recs">Loading…</p></section>
<div id="toast"></div>
<script>
  const count = document.querySelector('[data-testid="cart-count"]');
  const toast = (t) => { const el = document.getElementById("toast"); el.textContent = t; el.style.display = "block"; };
  fetch("/api/recommendations" + location.search).then((r) => r.json()).then((r) => (document.getElementById("recs").textContent = r.items.join(", ")));
  fetch("/api/session").then((r) => r.json()).then((s) => console.info("Session ready", s.currency));
  for (const b of document.querySelectorAll("button[data-sku]")) {
    b.addEventListener("click", async () => {
      const res = await fetch("/api/cart", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sku: b.dataset.sku, qty: 1, price: b.dataset.price, currency: "EUR" }) });
      const body = await res.json();
      if (!res.ok || body.error) { console.error("Add to cart failed:", body.error); return; }
      count.textContent = String(body.items);
      toast("Added to cart");
    });
  }
</script></body></html>`;

// The first request after start is slow (a cold cache), so a test with a short timeout fails once.
let warm = false;

createServer((req, res) => {
  const json = (status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.url.startsWith("/api/recommendations")) {
    const cold = req.url.includes("list=new") && !warm;
    if (req.url.includes("list=new")) warm = true;
    const delay = cold ? 2500 : 50;
    setTimeout(() => json(200, { items: ["Desk lamp", "Mug"] }), delay);
    return;
  }
  if (req.url === "/api/session") return json(200, { currency: "EUR", channel: "web-eu" });
  if (req.url === "/api/cart" && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const item = JSON.parse(raw);
      // The bug: the catalog price went up, the page still sends the old one.
      if (item.sku === "sku-1" && item.price !== "21.00") return json(409, { error: "Price changed: sku-1 is 21.00 EUR now, the request says 19.00" });
      json(200, { items: 1 });
    });
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(page);
}).listen(port, () => console.log(`Demo shop on http://localhost:${port}`));
