/* ---------------------------------------------------------
   درگاه ساختگی آقای پرداخت برای تست — فقط رفتار مستند v2 را تقلید می‌کند:

     POST /api/v2/create  { pin, amount, callback, invoice_id, ... }
          → { status: "success", transid }  |  { status: "error", code }
     GET  /startpay[/sandbox]/:transid      صفحهٔ پرداخت (دکمهٔ پرداخت/انصراف)
          → بازگشت به callback با transid, status, tracking_number, invoice_id, cardnumber
     POST /api/v2/verify  { pin, amount, transid }
          → { status: "success", code: 1 } بار اول، code: 2 بعد از آن
          → { status: "error", code: 0 | -8 | -9 | -10 }

   حالت‌های خرابی برای تست: "down" (۵۰۲ HTML)، "hang" (پاسخ نمی‌دهد → تایم‌اوت)،
   "reset" (قطع اتصال).
   --------------------------------------------------------- */
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface MockTxn {
  transid: string;
  pin: string;
  amount: number;
  callback: string;
  callbackMethod: string;
  invoiceId: string;
  paid: boolean;
  verified: boolean;
  trackingNumber: string;
}

export type FailMode = "ok" | "down" | "hang" | "reset";

export interface MockGateway {
  url: string;
  txns: Map<string, MockTxn>;
  calls: { path: string; body: Record<string, unknown> }[];
  /** پین‌هایی که درگاه می‌پذیرد */
  pins: Set<string>;
  createMode: FailMode;
  verifyMode: FailMode;
  /** اگر تنظیم شود create همیشه همین کد خطا را برمی‌گرداند */
  createErrorCode: number | null;
  /** کاربر روی صفحهٔ درگاه پرداخت می‌کند (بدون بازگشت به سایت) */
  pay(transid: string): MockTxn;
  /** آدرس بازگشتی که مرورگر پس از پرداخت/انصراف باز می‌کند */
  callbackUrl(transid: string, status: "1" | "0"): string;
  reset(): void;
  close(): Promise<void>;
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  try {
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    return Object.fromEntries(new URLSearchParams(raw));
  }
}

export async function startMockGateway(): Promise<MockGateway> {
  let seq = 0;
  const gw = {
    url: "",
    txns: new Map<string, MockTxn>(),
    calls: [] as { path: string; body: Record<string, unknown> }[],
    pins: new Set<string>(["sandbox"]),
    createMode: "ok" as FailMode,
    verifyMode: "ok" as FailMode,
    createErrorCode: null as number | null,
  } as MockGateway;

  gw.pay = (transid: string) => {
    const t = gw.txns.get(transid);
    if (!t) throw new Error(`mock: unknown transid ${transid}`);
    t.paid = true;
    t.trackingNumber = `TRK${transid}`;
    return t;
  };

  gw.callbackUrl = (transid: string, status: "1" | "0") => {
    const t = gw.txns.get(transid);
    if (!t) throw new Error(`mock: unknown transid ${transid}`);
    const q = new URLSearchParams({
      transid,
      status,
      invoice_id: t.invoiceId,
      tracking_number: status === "1" ? t.trackingNumber : "",
      cardnumber: status === "1" ? "603799******1234" : "",
    });
    return `${t.callback}?${q.toString()}`;
  };

  gw.reset = () => {
    gw.txns.clear();
    gw.calls.length = 0;
    gw.createMode = "ok";
    gw.verifyMode = "ok";
    gw.createErrorCode = null;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://mock");

    const start = url.pathname.match(/^\/startpay\/(?:sandbox\/)?([A-Za-z0-9_-]+)$/);
    if (req.method === "GET" && start) {
      const t = gw.txns.get(start[1]);
      if (!t) {
        res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<h1>تراکنش یافت نشد</h1>");
        return;
      }
      if (url.searchParams.get("action") === "pay") {
        gw.pay(t.transid);
        res.writeHead(302, { Location: gw.callbackUrl(t.transid, "1") });
        res.end();
        return;
      }
      if (url.searchParams.get("action") === "cancel") {
        res.writeHead(302, { Location: gw.callbackUrl(t.transid, "0") });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><meta charset="utf-8"><title>درگاه آزمایشی</title>` +
          `<h1>درگاه آزمایشی آقای پرداخت</h1><p id="amount">${t.amount}</p>` +
          `<a id="pay" href="?action=pay">پرداخت</a> <a id="cancel" href="?action=cancel">انصراف</a>`
      );
      return;
    }

    if (req.method !== "POST" || !url.pathname.startsWith("/api/v2/")) {
      res.writeHead(404);
      res.end();
      return;
    }

    const body = await readBody(req);
    gw.calls.push({ path: url.pathname, body });
    const mode = url.pathname === "/api/v2/create" ? gw.createMode : gw.verifyMode;
    if (mode === "hang") return; // هیچ پاسخی نمی‌دهد
    if (mode === "reset") {
      req.socket.destroy();
      return;
    }
    if (mode === "down") {
      res.writeHead(502, { "Content-Type": "text/html" });
      res.end("<html><body>502 Bad Gateway</body></html>");
      return;
    }

    const pin = String(body.pin ?? "");
    if (url.pathname === "/api/v2/create") {
      if (gw.createErrorCode !== null) return json(res, 422, { status: "error", code: gw.createErrorCode });
      if (!body.amount) return json(res, 422, { status: "error", code: -1 });
      if (!pin) return json(res, 422, { status: "error", code: -2 });
      if (!body.callback) return json(res, 422, { status: "error", code: -3 });
      const amount = Number(body.amount);
      if (!Number.isInteger(amount)) return json(res, 422, { status: "error", code: -4 });
      if (amount < 1000 || amount > 400_000_000) return json(res, 422, { status: "error", code: -5 });
      if (!gw.pins.has(pin)) return json(res, 422, { status: "error", code: -6 });
      const method = String(body.callback_method ?? "POST").toUpperCase();
      if (method !== "GET" && method !== "POST") return json(res, 422, { status: "error", code: -17 });
      const transid = `T${Date.now().toString(36)}${++seq}`;
      gw.txns.set(transid, {
        transid,
        pin,
        amount,
        callback: String(body.callback),
        callbackMethod: method,
        invoiceId: String(body.invoice_id ?? ""),
        paid: false,
        verified: false,
        trackingNumber: "",
      });
      return json(res, 200, { status: "success", transid });
    }

    if (url.pathname === "/api/v2/verify") {
      const transid = String(body.transid ?? "");
      if (!transid) return json(res, 422, { status: "error", code: -7 });
      const t = gw.txns.get(transid);
      if (!t) return json(res, 422, { status: "error", code: -8 });
      if (t.pin !== pin) return json(res, 422, { status: "error", code: -9 });
      if (Number(body.amount) !== t.amount) return json(res, 422, { status: "error", code: -10 });
      if (!t.paid) return json(res, 422, { status: "error", code: 0 });
      if (t.verified) return json(res, 200, { status: "success", code: "2" });
      t.verified = true;
      return json(res, 200, { status: "success", code: "1" });
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  gw.url = `http://127.0.0.1:${port}`;
  gw.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  return gw;
}
