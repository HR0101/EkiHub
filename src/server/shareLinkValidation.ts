import { buildShareQuery, parseShareParams } from "@/lib/shareUrl";
import {
  DEFAULT_FAIRNESS_WEIGHT,
  DEFAULT_FARE_WEIGHT,
  resolveOrigins,
} from "@/server/centerSearch";
import { MemberApiError } from "@/server/memberApi";
import { body, station, text } from "@/server/workspaceValidation";

/** 1つのリンクに入れられる駅数・人数・文字数の上限 */
const MAX_ORIGINS = 50;
const MAX_PEOPLE = 999;
const MAX_QUERY_LENGTH = 16_000;

/**
 * 受け取った条件を確かめ、保存するクエリを組み立て直す。
 * 送られてきた文字列はそのまま保存しない（外部サイトへ転送するリンクや、
 * 無関係な文章の置き場所に使われるのを防ぐため）。
 */
export async function validatedShareQuery(request: Request): Promise<string> {
  const query = text((await body(request)).query, MAX_QUERY_LENGTH, true);
  const params = parseShareParams(query);
  if (
    !params ||
    params.origins.length > MAX_ORIGINS ||
    params.origins.some(({ people }) => people > MAX_PEOPLE)
  )
    throw new MemberApiError("共有する条件を確認してください。", 400);

  const { originStations, unknown } = await resolveOrigins(params.origins);
  if (unknown.length > 0)
    throw new MemberApiError("登録されている駅を選択してください。", 400);

  const conditions = buildShareQuery({
    origins: originStations.map(({ name, people }) => ({ name, people })),
    mode: params.mode ?? "A",
    fairnessWeight: params.fairnessWeight ?? DEFAULT_FAIRNESS_WEIGHT,
    fareWeight: params.fareWeight ?? DEFAULT_FARE_WEIGHT,
  });
  const selected = await station(
    new URLSearchParams(query).get("station") ?? "",
    true,
  );
  return selected
    ? `${conditions}&station=${encodeURIComponent(selected)}`
    : conditions;
}
