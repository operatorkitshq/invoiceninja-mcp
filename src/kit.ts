// Small shared layer: free/pro tool registration, JSON output, error handling.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { ZodRawShape } from "zod";
import { Licence } from "./licence.js";

export type Tier = "free" | "pro";
export interface ToolDef<S extends ZodRawShape = ZodRawShape> {
  name: string;
  title: string;
  description: string;
  tier: Tier;
  write?: boolean; // changes data
  destructive?: boolean;
  input: S;
  run: (args: any) => Promise<unknown>;
}

export class UserError extends Error {}

export function out(value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 1);
  return { content: [{ type: "text" as const, text }] };
}

export function tool<S extends ZodRawShape>(t: ToolDef<S>): ToolDef {
  return t as unknown as ToolDef;
}

export async function startServer(opts: {
  name: string;
  version: string;
  instructions: string;
  licence: Licence;
  tools: ToolDef[];
  readOnly: boolean;
}) {
  const server = new McpServer({ name: opts.name, version: opts.version }, { instructions: opts.instructions });
  for (const t of opts.tools) {
    if (opts.readOnly && t.write) continue;
    const label = t.tier === "pro" ? `[Pro] ${t.description}` : t.description;
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: label,
        inputSchema: t.input,
        annotations: {
          title: t.title,
          readOnlyHint: !t.write,
          destructiveHint: !!t.destructive,
          openWorldHint: true,
        },
      },
      async (args: any) => {
        try {
          if (t.tier === "pro") {
            const l = await opts.licence.check();
            if (!l.ok) return { ...out(opts.licence.upsell(l.reason)), isError: true };
          }
          return out(await t.run(args ?? {}));
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          return { ...out(`Error: ${msg}`), isError: true };
        }
      },
    );
  }
  await server.connect(new StdioServerTransport());
}

export function env(name: string, required = true): string {
  const v = (process.env[name] || "").trim().replace(/^\$\{.*\}$/, "");
  if (!v && required) {
    console.error(`${name} is not set. See the README for setup.`);
    process.exit(1);
  }
  return v;
}

export function pick<T extends Record<string, any>>(o: T, keys: string[]): Partial<T> {
  const r: Record<string, any> = {};
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== "") r[k] = o[k];
  return r as Partial<T>;
}

export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export const daysBetween = (a: string, b: string) => Math.floor((Date.parse(b) - Date.parse(a)) / 86400000);
export const round2 = (n: number) => Math.round(n * 100) / 100;
