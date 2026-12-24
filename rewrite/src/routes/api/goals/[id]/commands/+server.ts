import { json } from "@sveltejs/kit";
import { api, validatedBody } from "$lib/server/api";
import { startup } from "$lib/server/startup";
import { z } from "zod";
const schema = z
  .object({
    requestId: z.string().trim().min(1).max(200),
    expectedRevision: z.number().int().positive(),
    action: z.enum([
      "start",
      "resume",
      "check",
      "edit",
      "pause",
      "done",
      "reopen",
      "delete",
    ]),
    patch: z.record(z.unknown()).optional(),
  })
  .strict();
export const POST = ({ params, request }: import("./$types").RequestEvent) =>
  api(async () => {
    const data = await validatedBody(request, schema);
    const runtime = await startup();
    return json(await runtime.goalCommand(params.id, data));
  });
