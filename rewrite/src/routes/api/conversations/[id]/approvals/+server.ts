import { api, validatedBody } from "$lib/server/api";
import { startup } from "$lib/server/startup";
import { z } from "zod";
const schema = z
  .object({
    taskId: z.number().int().positive(),
    key: z.string().regex(/^[a-f0-9]{64}$/),
    allow: z.boolean(),
  })
  .strict();
export const POST = ({ params, request }: import("./$types").RequestEvent) =>
  api(async () => {
    const data = await validatedBody(request, schema);
    const session = await (await startup()).getSession(params.id);
    await session.approve(data.taskId, data.key, data.allow);
    return new Response(null, { status: 204 });
  });
