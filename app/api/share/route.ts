import { memberError, memberJson, requireSameOrigin } from "@/server/memberApi";
import {
  limitShareLinkClient,
  shareLinkRepository,
} from "@/server/shareLinkRepository";
import { validatedShareQuery } from "@/server/shareLinkValidation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 検索条件を保存し、短縮リンクのIDを発行する（ログイン不要） */
export async function POST(request: Request): Promise<Response> {
  try {
    requireSameOrigin(request);
    limitShareLinkClient(request);
    const query = await validatedShareQuery(request);
    return memberJson(
      { id: shareLinkRepository().create(query) },
      { status: 201 },
    );
  } catch (error) {
    return memberError(error);
  }
}
