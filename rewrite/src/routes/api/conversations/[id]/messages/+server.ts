import { json } from "@sveltejs/kit";
import { api, body } from "$lib/server/api";
import { ApiError } from "$lib/server/errors";
import { startup } from "$lib/server/startup";
export const POST = ({
  params,
  request,
}: {
  params: { id: string };
  request: Request;
}) =>
  api(async () => {
    const session = await (await startup()).getSession(params.id);
    const { requestId, content, timezone } = await body(request);
    if (
      typeof requestId !== "string" ||
      !requestId.trim() ||
      requestId.length > 200 ||
      typeof content !== "string" ||
      !content.trim() ||
      content.length > 1000000
    )
      throw new ApiError(
        400,
        "INVALID_INPUT",
        "A request ID and message content are required",
      );
    if (timezone !== undefined) {
      if (typeof timezone !== "string" || !timezone || timezone.length > 100)
        throw new ApiError(400, "INVALID_INPUT", "Invalid timezone");
      try {
        new Intl.DateTimeFormat("en", { timeZone: timezone });
      } catch {
        throw new ApiError(400, "INVALID_INPUT", "Invalid timezone");
      }
    }
    return json(await session.submit(requestId, content, timezone), {
      status: 202,
    });
  });
