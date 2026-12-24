import { api, validatedBody } from "$lib/server/api";
import { startup } from "$lib/server/startup";
import { z } from "zod";
const schema = z.object({ id: z.string().uuid() }).strict();
export const POST = ({ params, request }: import("./$types").RequestEvent) =>
  api(async () => {
    const data = await validatedBody(request, schema);
    const session = await (await startup()).getSession(params.id);
    await session.cancelSchedule(data.id);
    return new Response(null, { status: 204 });
  });
