// Invoice Ninja MCP server by Operator Kits.
import { z } from "zod";
import { Licence } from "./licence.js";
import { daysBetween, env, pick, round2, startServer, today, tool, UserError } from "./kit.js";

const VERSION = "1.0.0";
const BASE = env("INVOICENINJA_URL").replace(/\/+$/, "").replace(/\/api\/v1$/, "") + "/api/v1";
const TOKEN = env("INVOICENINJA_TOKEN");
const READ_ONLY = /^(1|true|yes)$/i.test(process.env.INVOICENINJA_READ_ONLY || "");

const licence = new Licence({
  product: "invoiceninja-mcp",
  organizationId: "9bf11abe-456f-4450-8e1a-c1bfe5e77351",
  benefitId: "0b141424-95c3-4e63-8662-e53395c80ad8",
  buyUrl: "https://buy.polar.sh/polar_cl_dhbjCPxoEXdJ7JkxoEhczLroKMltDIeiGSqyU1f74D8",
});

// ---------- HTTP ----------
async function api(method: string, path: string, body?: unknown, query: Record<string, any> = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  const r = await fetch(url, {
    method,
    headers: {
      "X-API-TOKEN": TOKEN,
      "X-Requested-With": "XMLHttpRequest",
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": `invoiceninja-mcp/${VERSION}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await r.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 300) };
  }
  if (!r.ok) {
    if (r.status === 401 || r.status === 403) throw new UserError("Invoice Ninja refused the token (check INVOICENINJA_TOKEN and that the API is enabled on your plan).");
    const detail = data?.errors ? JSON.stringify(data.errors) : data?.message || data?.raw || "";
    throw new UserError(`Invoice Ninja ${r.status} on ${method} ${path}: ${detail}`.slice(0, 600));
  }
  return data;
}

async function listAll(path: string, query: Record<string, any> = {}, max = 2000) {
  const rows: any[] = [];
  for (let page = 1; rows.length < max; page++) {
    const d = await api("GET", path, undefined, { ...query, per_page: 100, page });
    rows.push(...(d.data || []));
    const p = d.meta?.pagination;
    if (!p || page >= p.total_pages || !(d.data || []).length) break;
  }
  return rows;
}

// ---------- Shaping (keep answers short for the model) ----------
const INVOICE_STATUS: Record<string, string> = { "1": "draft", "2": "sent", "3": "partial", "4": "paid", "5": "cancelled", "6": "reversed" };
const QUOTE_STATUS: Record<string, string> = { "1": "draft", "2": "sent", "3": "approved", "4": "converted", "-1": "expired" };

function contactName(c: any) {
  const ct = (c?.contacts || [])[0] || {};
  return [ct.first_name, ct.last_name].filter(Boolean).join(" ") || undefined;
}
const shapeClient = (c: any) => ({
  id: c.id,
  number: c.number,
  name: c.display_name || c.name || contactName(c),
  contact: contactName(c),
  email: (c.contacts || [])[0]?.email || undefined,
  balance: c.balance,
  paid_to_date: c.paid_to_date,
  ...(c.is_deleted ? { deleted: true } : {}),
  ...(c.archived_at ? { archived: true } : {}),
});
function invoiceStatus(i: any) {
  const s = INVOICE_STATUS[String(i.status_id)] || String(i.status_id);
  if ((s === "sent" || s === "partial") && i.due_date && i.due_date < today() && Number(i.balance) > 0) return `${s}, overdue`;
  return s;
}
const shapeInvoice = (i: any, full = false) => ({
  id: i.id,
  number: i.number,
  client_id: i.client_id,
  ...(i.client ? { client: i.client.display_name || i.client.name } : {}),
  status: invoiceStatus(i),
  date: i.date,
  due_date: i.due_date || undefined,
  amount: i.amount,
  balance: i.balance,
  ...(full
    ? {
        po_number: i.po_number || undefined,
        public_notes: i.public_notes || undefined,
        line_items: (i.line_items || []).map((l: any) => pick(l, ["product_key", "notes", "quantity", "cost", "discount", "tax_name1", "tax_rate1", "line_total"])),
        link: (i.invitations || [])[0]?.link || undefined,
      }
    : {}),
});
const shapeQuote = (q: any, full = false) => ({
  ...shapeInvoice(q, full),
  status: QUOTE_STATUS[String(q.status_id)] || String(q.status_id),
  valid_until: q.due_date || undefined,
  ...(q.invoice_id ? { invoice_id: q.invoice_id } : {}),
});
const shapePayment = (p: any) => ({
  id: p.id,
  number: p.number,
  client_id: p.client_id,
  date: p.date,
  amount: p.amount,
  refunded: p.refunded || undefined,
  reference: p.transaction_reference || undefined,
  invoices: (p.paymentables || []).filter((x: any) => x.invoice_id).map((x: any) => x.invoice_id),
});
const page = (d: any, shape: (x: any) => any) => ({
  results: (d.data || []).map(shape),
  page: d.meta?.pagination?.current_page,
  total_pages: d.meta?.pagination?.total_pages,
  total: d.meta?.pagination?.total,
});

const lineItem = z.object({
  product_key: z.string().optional().describe("Product or service name"),
  notes: z.string().optional().describe("Line description"),
  quantity: z.number().default(1),
  cost: z.number().describe("Unit price, excluding tax"),
  discount: z.number().optional(),
  tax_name1: z.string().optional().describe("e.g. VAT"),
  tax_rate1: z.number().optional().describe("e.g. 20 for 20 %"),
});
const pg = { page: z.number().int().min(1).default(1), per_page: z.number().int().min(1).max(100).default(25) };

// ---------- Tools ----------
const tools = [
  // ----- free: read -----
  tool({
    name: "ninja_list_clients", title: "List clients", tier: "free",
    description: "Search clients by name, email or number. Returns id, balance owed and paid to date.",
    input: { search: z.string().optional(), include_archived: z.boolean().default(false), ...pg },
    run: async (a) => page(await api("GET", "/clients", undefined, { filter: a.search, status: a.include_archived ? "active,archived" : "active", page: a.page, per_page: a.per_page, sort: "name|asc" }), shapeClient),
  }),
  tool({
    name: "ninja_get_client", title: "Get client", tier: "free",
    description: "Full details of one client: contacts, address, balance, and their 10 latest invoices.",
    input: { client_id: z.string() },
    run: async (a) => {
      const c = (await api("GET", `/clients/${a.client_id}`)).data;
      const inv = await api("GET", "/invoices", undefined, { client_id: a.client_id, per_page: 10, sort: "date|desc" });
      return {
        ...shapeClient(c),
        contacts: (c.contacts || []).map((x: any) => pick(x, ["first_name", "last_name", "email", "phone"])),
        address: pick(c, ["address1", "address2", "city", "state", "postal_code", "country_id"]),
        vat_number: c.vat_number || undefined,
        latest_invoices: (inv.data || []).map((i: any) => shapeInvoice(i)),
      };
    },
  }),
  tool({
    name: "ninja_list_invoices", title: "List invoices", tier: "free",
    description: "List invoices, newest first. Filter by status (draft, sent, unpaid, overdue, paid), client or search text.",
    input: {
      status: z.enum(["all", "draft", "sent", "unpaid", "overdue", "paid"]).default("all"),
      client_id: z.string().optional(), search: z.string().optional(), ...pg,
    },
    run: async (a) => page(await api("GET", "/invoices", undefined, {
      client_status: a.status === "all" ? undefined : a.status, client_id: a.client_id, filter: a.search,
      include: "client", sort: "date|desc", page: a.page, per_page: a.per_page,
    }), (i) => shapeInvoice(i)),
  }),
  tool({
    name: "ninja_get_invoice", title: "Get invoice", tier: "free",
    description: "One invoice with its lines, notes and the client's payment link.",
    input: { invoice_id: z.string() },
    run: async (a) => shapeInvoice((await api("GET", `/invoices/${a.invoice_id}`, undefined, { include: "client" })).data, true),
  }),
  tool({
    name: "ninja_list_quotes", title: "List quotes", tier: "free",
    description: "List quotes (estimates), newest first, optionally by status or client.",
    input: { status: z.enum(["all", "draft", "sent", "approved", "expired"]).default("all"), client_id: z.string().optional(), search: z.string().optional(), ...pg },
    run: async (a) => page(await api("GET", "/quotes", undefined, {
      client_status: a.status === "all" ? undefined : a.status, client_id: a.client_id, filter: a.search,
      include: "client", sort: "date|desc", page: a.page, per_page: a.per_page,
    }), (q) => shapeQuote(q)),
  }),
  tool({
    name: "ninja_list_payments", title: "List payments", tier: "free",
    description: "List payments received, newest first, optionally for one client.",
    input: { client_id: z.string().optional(), ...pg },
    run: async (a) => page(await api("GET", "/payments", undefined, { client_id: a.client_id, sort: "date|desc", page: a.page, per_page: a.per_page }), shapePayment),
  }),
  tool({
    name: "ninja_list_products", title: "List products", tier: "free",
    description: "Search the product and service catalogue (name, description, price).",
    input: { search: z.string().optional(), ...pg },
    run: async (a) => page(await api("GET", "/products", undefined, { filter: a.search, page: a.page, per_page: a.per_page }),
      (p: any) => ({ id: p.id, product_key: p.product_key, notes: p.notes || undefined, price: p.price, cost: p.cost || undefined, tax_name1: p.tax_name1 || undefined, tax_rate1: p.tax_rate1 || undefined })),
  }),

  // ----- pro: write -----
  tool({
    name: "ninja_create_client", title: "Create client", tier: "pro", write: true,
    description: "Create a client with a main contact.",
    input: {
      name: z.string(), contact_first_name: z.string().optional(), contact_last_name: z.string().optional(),
      email: z.string().optional(), phone: z.string().optional(), address1: z.string().optional(), city: z.string().optional(),
      postal_code: z.string().optional(), vat_number: z.string().optional(),
    },
    run: async (a) => shapeClient((await api("POST", "/clients", {
      name: a.name, address1: a.address1, city: a.city, postal_code: a.postal_code, vat_number: a.vat_number,
      contacts: [{ first_name: a.contact_first_name || "", last_name: a.contact_last_name || "", email: a.email || "", phone: a.phone || "", send_email: true }],
    })).data),
  }),
  tool({
    name: "ninja_create_invoice", title: "Create invoice", tier: "pro", write: true,
    description: "Create an invoice for a client. Saved as draft unless mark_sent or send_email is true.",
    input: {
      client_id: z.string(), line_items: z.array(lineItem).min(1),
      date: z.string().optional().describe("YYYY-MM-DD, default today"), due_date: z.string().optional().describe("YYYY-MM-DD"),
      po_number: z.string().optional(), public_notes: z.string().optional(),
      mark_sent: z.boolean().default(false), send_email: z.boolean().default(false).describe("Email it to the client now"),
    },
    run: async (a) => shapeInvoice((await api("POST", "/invoices", {
      client_id: a.client_id, date: a.date || today(), due_date: a.due_date, po_number: a.po_number, public_notes: a.public_notes,
      line_items: a.line_items.map((l: any) => ({ ...l, type_id: "1" })),
    }, { mark_sent: a.mark_sent || a.send_email || undefined, send_email: a.send_email || undefined, include: "client" })).data, true),
  }),
  tool({
    name: "ninja_create_quote", title: "Create quote", tier: "pro", write: true,
    description: "Create a quote (estimate) for a client, optionally emailing it.",
    input: {
      client_id: z.string(), line_items: z.array(lineItem).min(1), valid_until: z.string().optional().describe("YYYY-MM-DD"),
      public_notes: z.string().optional(), send_email: z.boolean().default(false),
    },
    run: async (a) => shapeQuote((await api("POST", "/quotes", {
      client_id: a.client_id, date: today(), due_date: a.valid_until, public_notes: a.public_notes,
      line_items: a.line_items.map((l: any) => ({ ...l, type_id: "1" })),
    }, { send_email: a.send_email || undefined, mark_sent: a.send_email || undefined, include: "client" })).data, true),
  }),
  tool({
    name: "ninja_convert_quote", title: "Convert quote to invoice", tier: "pro", write: true,
    description: "Turn an approved or sent quote into an invoice. Returns the new invoice.",
    input: { quote_id: z.string() },
    run: async (a) => {
      await api("POST", "/quotes/bulk", { action: "convert_to_invoice", ids: [a.quote_id] });
      const q = (await api("GET", `/quotes/${a.quote_id}`)).data;
      if (!q.invoice_id) return { quote: shapeQuote(q), note: "Converted; invoice id not returned yet, list the client's invoices." };
      return shapeInvoice((await api("GET", `/invoices/${q.invoice_id}`, undefined, { include: "client" })).data, true);
    },
  }),
  tool({
    name: "ninja_invoice_action", title: "Invoice action", tier: "pro", write: true,
    description: "Run an action on one or more invoices: email (send to client), mark_sent, mark_paid, archive, cancel.",
    input: { invoice_ids: z.array(z.string()).min(1).max(50), action: z.enum(["email", "mark_sent", "mark_paid", "archive", "cancel"]) },
    run: async (a) => {
      await api("POST", "/invoices/bulk", { action: a.action, ids: a.invoice_ids });
      return { done: a.action, invoice_ids: a.invoice_ids };
    },
  }),
  tool({
    name: "ninja_record_payment", title: "Record payment", tier: "pro", write: true,
    description: "Record a payment received against an invoice (full or partial).",
    input: {
      invoice_id: z.string(), amount: z.number().optional().describe("Default: the invoice balance"),
      date: z.string().optional().describe("YYYY-MM-DD, default today"), reference: z.string().optional(),
      email_receipt: z.boolean().default(false),
    },
    run: async (a) => {
      const inv = (await api("GET", `/invoices/${a.invoice_id}`)).data;
      const amount = a.amount ?? Number(inv.balance);
      if (!(amount > 0)) throw new UserError(`Invoice ${inv.number} has nothing left to pay.`);
      const p = (await api("POST", "/payments", {
        client_id: inv.client_id, amount, date: a.date || today(), transaction_reference: a.reference,
        invoices: [{ invoice_id: inv.id, amount }],
      }, { email_receipt: a.email_receipt || undefined })).data;
      return { payment: shapePayment(p), invoice: shapeInvoice((await api("GET", `/invoices/${inv.id}`)).data) };
    },
  }),

  // ----- pro: workflows -----
  tool({
    name: "ninja_aging_report", title: "Receivables aging report", tier: "pro",
    description: "Who owes you what: unpaid invoices grouped by client and by days overdue (current, 1-30, 31-60, 61-90, 90+).",
    input: {},
    run: async () => {
      const rows = await listAll("/invoices", { client_status: "unpaid", include: "client" });
      const buckets = ["current", "1-30", "31-60", "61-90", "90+"] as const;
      const totals: Record<string, number> = Object.fromEntries(buckets.map((b) => [b, 0]));
      const byClient: Record<string, any> = {};
      const t = today();
      for (const i of rows) {
        const bal = Number(i.balance) || 0;
        if (bal <= 0 || ["1", "5", "6"].includes(String(i.status_id))) continue;
        const late = i.due_date ? daysBetween(i.due_date, t) : 0;
        const b = late <= 0 ? "current" : late <= 30 ? "1-30" : late <= 60 ? "31-60" : late <= 90 ? "61-90" : "90+";
        totals[b] += bal;
        const k = i.client_id;
        byClient[k] ??= { client_id: k, client: i.client?.display_name || i.client?.name, total: 0, oldest_days_late: 0, invoices: [] };
        byClient[k].total += bal;
        byClient[k].oldest_days_late = Math.max(byClient[k].oldest_days_late, late);
        byClient[k].invoices.push({ id: i.id, number: i.number, due_date: i.due_date, days_late: Math.max(late, 0), balance: bal });
      }
      const clients = Object.values(byClient).map((c: any) => ({ ...c, total: round2(c.total) })).sort((a: any, b: any) => b.total - a.total);
      return {
        as_of: t,
        total_outstanding: round2(Object.values(totals).reduce((s, n) => s + n, 0)),
        buckets: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, round2(v)])),
        clients,
        note: "Amounts are in each client's own currency; mixed currencies are summed as-is.",
      };
    },
  }),
  tool({
    name: "ninja_revenue_summary", title: "Revenue summary", tier: "pro",
    description: "Invoiced vs collected per month over a date range, plus top clients by payments.",
    input: { from: z.string().describe("YYYY-MM-DD"), to: z.string().optional().describe("YYYY-MM-DD, default today") },
    run: async (a) => {
      const to = a.to || today();
      const [invoices, payments, clients] = await Promise.all([
        listAll("/invoices", { sort: "date|desc" }, 5000),
        listAll("/payments", { sort: "date|desc" }, 5000),
        listAll("/clients", { status: "active,archived" }, 5000),
      ]);
      const names = Object.fromEntries(clients.map((c: any) => [c.id, c.display_name || c.name]));
      const months: Record<string, { invoiced: number; collected: number; invoices: number }> = {};
      const m = (d: string) => (months[d.slice(0, 7)] ??= { invoiced: 0, collected: 0, invoices: 0 });
      for (const i of invoices) {
        if (!i.date || i.date < a.from || i.date > to || ["1", "5", "6"].includes(String(i.status_id)) || i.is_deleted) continue;
        const x = m(i.date); x.invoiced += Number(i.amount) || 0; x.invoices++;
      }
      const perClient: Record<string, number> = {};
      for (const p of payments) {
        if (!p.date || p.date < a.from || p.date > to || p.is_deleted) continue;
        const net = (Number(p.amount) || 0) - (Number(p.refunded) || 0);
        m(p.date).collected += net;
        perClient[p.client_id] = (perClient[p.client_id] || 0) + net;
      }
      const series = Object.entries(months).sort().map(([month, v]) => ({ month, invoices: v.invoices, invoiced: round2(v.invoiced), collected: round2(v.collected) }));
      return {
        from: a.from, to,
        total_invoiced: round2(series.reduce((s, x) => s + x.invoiced, 0)),
        total_collected: round2(series.reduce((s, x) => s + x.collected, 0)),
        months: series,
        top_clients: Object.entries(perClient).sort((x, y) => y[1] - x[1]).slice(0, 10).map(([id, v]) => ({ client_id: id, client: names[id], collected: round2(v) })),
      };
    },
  }),
  tool({
    name: "ninja_send_reminders", title: "Send overdue reminders", tier: "pro", write: true,
    description: "Find overdue invoices and email a reminder for each. Runs as a dry run (list only) unless dry_run is false.",
    input: {
      min_days_late: z.number().int().min(1).default(1), dry_run: z.boolean().default(true),
      template: z.enum(["reminder1", "reminder2", "reminder3", "reminder_endless"]).default("reminder1"),
      client_id: z.string().optional(),
    },
    run: async (a) => {
      const rows = await listAll("/invoices", { client_status: "overdue", client_id: a.client_id, include: "client" });
      const t = today();
      const due = rows
        .map((i: any) => ({ i, late: i.due_date ? daysBetween(i.due_date, t) : 0 }))
        .filter(({ i, late }) => late >= a.min_days_late && Number(i.balance) > 0)
        .map(({ i, late }) => ({ id: i.id, number: i.number, client: i.client?.display_name || i.client?.name, days_late: late, balance: i.balance }));
      if (a.dry_run) return { dry_run: true, would_remind: due, how_to_send: "Call again with dry_run: false to email these reminders." };
      const sent: any[] = [], failed: any[] = [];
      for (const d of due) {
        try {
          await api("POST", "/emails", { entity: "invoice", entity_id: d.id, template: `email_template_${a.template}`, subject: "", body: "" });
          sent.push(d);
        } catch (e) {
          failed.push({ ...d, error: (e as Error).message });
        }
      }
      return { sent, failed };
    },
  }),
  tool({
    name: "ninja_licence_status", title: "Licence status", tier: "free",
    description: "Check whether a Pro licence is active and where to get one.",
    input: {},
    run: async () => {
      const l = await licence.check();
      return { pro: l.ok, detail: l.reason, ...(l.ok ? {} : { get_pro: "https://buy.polar.sh/polar_cl_dhbjCPxoEXdJ7JkxoEhczLroKMltDIeiGSqyU1f74D8" }), read_only_mode: READ_ONLY };
    },
  }),
];

await startServer({
  name: "invoiceninja-mcp",
  version: VERSION,
  licence,
  readOnly: READ_ONLY,
  tools,
  instructions:
    "Invoice Ninja (invoicing). Look up ids with the list tools before acting. Amounts are in the client's currency. " +
    "Before sending emails or recording payments, confirm the exact invoices and amounts with the user. " +
    "Tools marked [Pro] need a licence; if one returns the upgrade message, tell the user once and continue with free tools.",
});
