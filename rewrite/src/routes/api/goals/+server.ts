import { json } from "@sveltejs/kit";
import { api } from "$lib/server/api";
import { startup } from "$lib/server/startup";
export const GET = ({ url }: import("./$types").RequestEvent) =>
  api(async () => {
    const runtime = await startup();
    return json(
      url.searchParams.has("sidebar")
        ? await runtime.goalSidebar()
        : await runtime.listGoals(),
    );
  });
