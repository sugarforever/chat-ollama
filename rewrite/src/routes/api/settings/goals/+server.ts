import { json } from "@sveltejs/kit";
import { api, validatedBody } from "$lib/server/api";
import { startup } from "$lib/server/startup";
import { z } from "zod";
const schema = z.object({ limit: z.number().int().min(0).max(10000) }).strict();
export const GET = () =>
  api(async () => json({ limit: await (await startup()).unattendedLimit() }));
export const POST = ({ request }: import("./$types").RequestEvent) =>
  api(async () => {
    const data = await validatedBody(request, schema);
    const runtime = await startup();
    await runtime.setUnattendedLimit(data.limit);
    return json(data);
  });
