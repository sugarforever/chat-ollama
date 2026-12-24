import { json } from "@sveltejs/kit";
import { api, validatedBody } from "$lib/server/api";
import { startup } from "$lib/server/startup";
import { z } from "zod";
const schema = z
  .object({
    taskId: z.number().int().positive(),
    text: z.string().trim().min(1).max(1000000),
    requestId: z.string().trim().min(1).max(200),
  })
  .strict();
export const POST = ({ params, request }: import("./$types").RequestEvent) =>
  api(async () => {
    const data = await validatedBody(request, schema);
    const session = await (await startup()).getSession(params.id);
    return json(await session.answer(data.taskId, data.text, data.requestId));
  });
