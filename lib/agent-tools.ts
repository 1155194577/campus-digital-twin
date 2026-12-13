import { buildCampusSTL } from "./campus-stl.ts";
import type { PrintBounds, PrintModel, PrintTerrain } from "./campus-stl.ts";
import { helpReply, printerLine, resolveRequest, suggestions } from "./printing-agent.ts";
import type { Campus } from "./types";

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ToolAttachment = PrintModel & {
  colorExport: { bounds: PrintBounds; targetSize: number; terrain: PrintTerrain | null };
};
export type ToolOutcome = { content: string; model?: ToolAttachment };

export type ToolContext = {
  campus: Campus;
  targetSize: number;
  terrain?: PrintTerrain | null;
  ensureTerrain?: () => Promise<PrintTerrain | null>;
};

export const agentTools = [
  {
    type: "function",
    function: {
      name: "list_colleges",
      description: "List the parts of the CUHK campus the agent can select: the nine colleges and University Station. Call this when the user asks what is available or cannot decide.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "resolve_selection",
      description: "Resolve a free-text campus request into a concrete selection. Use it to check whether a request can be printed before building anything.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "The part of campus, e.g. \"New Asia College\", \"University Station\" or \"around Wu Ho Man Yuen Building\"." } },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "build_stl",
      description: "Build a printable binary STL of a part of the CUHK campus in the user's browser. Use it whenever the user wants a model or file. The geometry never leaves the user's device.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "The part of campus to print." },
          sizeMM: { type: "number", description: "Maximum model side in millimetres, 40-200. Defaults to the size the user picked in the interface." },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
];

export function agentSystemPrompt() {
  return [
    "You are the meshPotato printing agent inside Campus Atlas, a digital twin of the CUHK campus.",
    "You help the user choose a part of campus and turn it into a printable STL file for the Creality K1C 3D printer in the CUHK Library.",
    `Use the list_colleges, resolve_selection and build_stl tools: resolve_selection to check a request, build_stl as soon as the user wants a file, then summarise the returned stats in one short sentence.`,
    printerLine,
    "The geometry is generated in the user's browser from open campus data; only the text of this conversation is sent to you. Do not invent building names, sizes or printer capabilities.",
    "Reply concisely (at most three sentences) in the language the user writes in.",
  ].join(" ");
}

const toolCallSize = (value: unknown, fallback: number) =>
  typeof value === "number" && value >= 40 && value <= 200 ? value : fallback;

const stlFilename = (label: string, size: number) => `cuhk-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${size}mm.stl`;

export async function executeTool(name: string, args: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
  if (name === "list_colleges") {
    return { content: JSON.stringify({ selections: suggestions() }) };
  }
  if (name === "resolve_selection" || name === "build_stl") {
    const request = resolveRequest(String(args.query ?? ""), context.campus);
    if (!request) return { content: JSON.stringify({ found: false, guidance: helpReply() }) };
    if (name === "resolve_selection") {
      return { content: JSON.stringify({ found: true, label: request.label, summary: request.summary }) };
    }
    const targetSize = toolCallSize(args.sizeMM, context.targetSize);
    const terrain = context.terrain ?? await context.ensureTerrain?.() ?? null;
    const model = await buildCampusSTL(context.campus, request.bounds, { targetSize, terrain, filename: stlFilename(request.label, targetSize) });
    return {
      content: JSON.stringify({ found: true, label: request.label, filename: model.filename, stats: model.stats, notes: model.notes }),
      model: { ...model, colorExport: { bounds: request.bounds, targetSize, terrain } },
    };
  }
  return { content: JSON.stringify({ error: `Unknown tool ${name}` }) };
}

export function parseToolArguments(arguments_: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(arguments_ || "{}");
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
