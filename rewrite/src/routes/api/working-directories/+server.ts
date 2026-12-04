import { json } from "@sveltejs/kit";
import { api } from "$lib/server/api";
import { listWorkingDirectories } from "$lib/server/runtime/working-directory";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ url }) =>
  api(async () => json(
    await listWorkingDirectories(url.searchParams.get("path")),
    { headers: { "cache-control": "no-store" } },
  ));
