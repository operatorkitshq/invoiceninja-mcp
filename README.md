# Invoice Ninja MCP

Run your invoicing from Claude. This MCP server connects Claude (Desktop, Code, or any MCP client) to **Invoice Ninja v5**, cloud or self-hosted.

Ask things like:

- "Who owes me money, and how late are they?"
- "Invoice Acme for 12 hours of consulting at 90 €, due in 30 days, and email it."
- "Turn quote 0042 into an invoice."
- "Record the 1,200 € bank transfer from Studio Nord against their open invoice."
- "How much did I invoice vs collect each month this year?"
- "Send a reminder for every invoice more than 15 days late." (dry run first)

## Install (one command)

You need Node.js 20+ and an Invoice Ninja API token (Settings → Account Management → Integrations → API Tokens).

**Claude Code**

```bash
claude mcp add invoiceninja \
  -e INVOICENINJA_URL=https://invoicing.co \
  -e INVOICENINJA_TOKEN=your-token \
  -- npx -y github:operatorkitshq/invoiceninja-mcp
```

Self-hosted? Use your own URL, e.g. `https://billing.example.com`.

**Claude Desktop**: download `invoiceninja-mcp.mcpb` from the [latest release](https://github.com/operatorkitshq/invoiceninja-mcp/releases/latest) and double-click it. Or add this to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "invoiceninja": {
      "command": "npx",
      "args": ["-y", "github:operatorkitshq/invoiceninja-mcp"],
      "env": {
        "INVOICENINJA_URL": "https://invoicing.co",
        "INVOICENINJA_TOKEN": "your-token",
        "OPERATORKITS_LICENSE_KEY": "optional, for Pro tools"
      }
    }
  }
}
```

## Tools

| Tool | Plan | What it does |
|---|---|---|
| `ninja_list_clients` | Free | Search clients, with balance owed |
| `ninja_get_client` | Free | Client details and latest invoices |
| `ninja_list_invoices` | Free | Filter by draft / sent / unpaid / overdue / paid |
| `ninja_get_invoice` | Free | Lines, notes, client payment link |
| `ninja_list_quotes` | Free | Quotes by status or client |
| `ninja_list_payments` | Free | Payments received |
| `ninja_list_products` | Free | Product and service catalogue |
| `ninja_licence_status` | Free | Is Pro active? |
| `ninja_create_client` | Pro | New client with main contact |
| `ninja_create_invoice` | Pro | New invoice, optionally mark sent or email |
| `ninja_create_quote` | Pro | New quote, optionally email |
| `ninja_convert_quote` | Pro | Quote → invoice |
| `ninja_invoice_action` | Pro | Email, mark sent, mark paid, archive, cancel (bulk) |
| `ninja_record_payment` | Pro | Full or partial payment against an invoice |
| `ninja_aging_report` | Pro | Receivables by client and days late (current, 1-30, 31-60, 61-90, 90+) |
| `ninja_revenue_summary` | Pro | Invoiced vs collected per month, top clients |
| `ninja_send_reminders` | Pro | Overdue reminders in bulk, dry run by default |

Answers are trimmed to what matters, so Claude reads less and costs less.

## Pro licence

The read tools are free forever. Pro unlocks writing and the workflows: **$9/month**, cancel anytime.

**[Get Invoice Ninja MCP Pro →](https://buy.polar.sh/polar_cl_dhbjCPxoEXdJ7JkxoEhczLroKMltDIeiGSqyU1f74D8)**

You receive a licence key by email right after paying. Add it as `OPERATORKITS_LICENSE_KEY` (in the `claude mcp add` command add `-e OPERATORKITS_LICENSE_KEY=...`). The key is checked once a day; the server keeps working offline for up to 7 days.

## Settings

| Variable | Required | |
|---|---|---|
| `INVOICENINJA_URL` | yes | `https://invoicing.co` for the cloud, or your self-hosted URL |
| `INVOICENINJA_TOKEN` | yes | API token |
| `OPERATORKITS_LICENSE_KEY` | for Pro | Licence key from your purchase |
| `INVOICENINJA_READ_ONLY` | no | `true` hides every tool that changes data |

Note: on the Invoice Ninja cloud, API access needs a paid Invoice Ninja plan. Self-hosted instances have it for free.

## Safety

- Nothing is sent or charged without a tool call you can see; Claude is told to confirm invoices and amounts first.
- `ninja_send_reminders` only lists what it would send until you pass `dry_run: false`.
- Read-only mode for shared or cautious setups.
- Your token stays on your machine. The only other call is the daily licence check to Polar (only the licence key is sent).

## Support

Open an issue on GitHub. Not affiliated with Invoice Ninja.
