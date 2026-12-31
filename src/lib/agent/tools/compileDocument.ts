import { z } from "zod";
import { defineTool, type Tool } from "@/lib/framework";
import { checkDocument, type TypstEngine } from "../typstCheck";
import { TAG_NETWORK } from "./policy";

export function createCompileDocumentTool(engine: TypstEngine): Tool<{ format: "typst"; source: string }> {
  return defineTool({
    name: "compile_document",
    description:
      "Compile a Typst document and report facts about it. Returns ok, errors (compiler messages when it does not " +
      "compile), pageCount, fillRatio (content height divided by page height; above 1 means the content overflows " +
      "the page), charCount (body characters), and remainingLines and remainingChars (estimated capacity on the " +
      "first page in whole additional body lines and the characters they can hold, or null when unknown). " +
      "remainingPt estimates usable first-page space. layout reports last-page space to the physical bottom (including margin), " +
      "page break locations and likely causes, and possible text/text or text/rule overlaps. Unknown means insufficient evidence. " +
      "When the automatic fixes changed the source, it also returns " +
      "sanitizedSource (the fixed source): use that from then on. Without sanitizedSource, the source you sent " +
      "was compiled unchanged.",
    inputSchema: z.object({ format: z.literal("typst"), source: z.string().min(1) }),
    access: "read",
    // The Typst compiler downloads the @preview packages named in the source over the network.
    tags: [TAG_NETWORK],
    execute: async ({ source }) => checkDocument(source, engine),
  });
}
