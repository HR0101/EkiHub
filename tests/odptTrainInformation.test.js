import assert from "node:assert/strict";

import { test } from "vitest";

import {
  buildRailwayTitleMap,
  createOdptTrainInformationClient,
  normalizeTrainInformation
} from "../lib/odptTrainInformation.js";

const NOW = new Date("2026-07-29T03:00:00.000Z");

test("ODPT運行情報を表示用データへ正規化する", () => {
  const railwayRef = "odpt.Railway:TokyoMetro.Ginza";
  const titles = buildRailwayTitleMap([
    {
      "@id": railwayRef,
      "odpt:railwayTitle": { ja: "東京メトロ銀座線", en: "Ginza Line" }
    }
  ]);
  const items = normalizeTrainInformation(
    [
      {
        "@id": "alert",
        "odpt:railway": railwayRef,
        "dc:date": "2026-07-29T11:58:00+09:00",
        "dct:valid": "2026-07-29T12:15:00+09:00",
        "odpt:frequency": 30,
        "odpt:trainInformationStatus": { ja: "遅延" },
        "odpt:trainInformationText": { ja: "一部列車に遅れが出ています。" }
      },
      {
        "@id": "normal",
        "odpt:railway": "odpt.Railway:Example.Normal",
        "dc:date": "2026-07-29T11:59:00+09:00",
        "odpt:trainInformationText": "現在、平常どおり運転しています。"
      },
      {
        "@id": "expired",
        "odpt:railway": "odpt.Railway:Example.Expired",
        "dct:valid": "2026-07-29T11:00:00+09:00",
        "odpt:trainInformationText": "古い情報"
      }
    ],
    titles,
    NOW
  );

  assert.equal(items.length, 2);
  assert.equal(items[0].id, "alert");
  assert.equal(items[0].railway, "東京メトロ銀座線");
  assert.equal(items[0].isNormal, false);
  assert.equal(items[0].refreshAfterSeconds, 30);
  assert.equal(items[1].railway, "Normal");
  assert.equal(items[1].isNormal, true);
});

test("遅延なし・本日の運行終了・異常を別の表示状態に分類する", () => {
  const items = normalizeTrainInformation(
    [
      {
        "@id": "no-delay",
        "odpt:railway": "odpt.Railway:Example.NoDelay",
        "odpt:trainInformationText": "現在、１５分以上の遅延はありません。"
      },
      {
        "@id": "ended",
        "odpt:railway": "odpt.Railway:Example.Ended",
        "odpt:trainInformationText": "本日の列車の運転は終了しました。"
      },
      {
        "@id": "suspended",
        "odpt:railway": "odpt.Railway:Example.Suspended",
        "odpt:trainInformationStatus": "運転見合わせ",
        "odpt:trainInformationText": "安全確認のため運転を見合わせています。"
      }
    ],
    new Map(),
    NOW
  );

  assert.equal(items.find((item) => item.id === "no-delay").serviceState, "normal");
  assert.equal(items.find((item) => item.id === "ended").serviceState, "ended");
  assert.equal(items.find((item) => item.id === "ended").isServiceEnded, true);
  assert.equal(items.find((item) => item.id === "suspended").serviceState, "alert");
});

test("クライアントはODPTレスポンスを更新間隔内でキャッシュする", async () => {
  const responses = {
    "odpt:TrainInformation": [
      {
        "@id": "normal",
        "odpt:railway": "odpt.Railway:Example.Line",
        "dc:date": "2026-07-29T11:59:00+09:00",
        "odpt:frequency": 45,
        "odpt:trainInformationText": "平常どおり運転しています。"
      }
    ],
    "odpt:Railway": [
      {
        "@id": "odpt.Railway:Example.Line",
        "odpt:railwayTitle": { ja: "サンプル線" }
      }
    ]
  };
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(String(url));
    const resource = String(url).includes("TrainInformation")
      ? "odpt:TrainInformation"
      : "odpt:Railway";
    return {
      ok: true,
      json: async () => responses[resource]
    };
  };
  const client = createOdptTrainInformationClient({
    token: "  secret-token \n",
    fetchImpl,
    now: () => NOW
  });

  const first = await client.getTrainInformation();
  const second = await client.getTrainInformation();

  assert.equal(first.items[0].railway, "サンプル線");
  assert.equal(first.refreshAfterSeconds, 45);
  assert.equal(second, first);
  assert.equal(requested.length, 2);
  assert.ok(requested.every((url) => url.includes("acl%3AconsumerKey=secret-token")));
  assert.ok(requested.every((url) => !url.includes("%20")));
});

test("アクセストークン未設定時は設定エラーにする", async () => {
  const client = createOdptTrainInformationClient({ token: "  \n" });
  await assert.rejects(client.getTrainInformation(), { code: "ODPT_NOT_CONFIGURED" });
});

/** 本文だけを渡したときの判定結果 */
function stateOf(text, status) {
  const [item] = normalizeTrainInformation(
    [{ "@id": "x", "odpt:trainInformationText": text, "odpt:trainInformationStatus": status }],
    new Map(),
    NOW
  );
  return item.serviceState;
}

test.each([
  ["現在、平常運転ではありません。遅延が発生しています。"],
  ["通常より大幅に遅れて運転しています。"],
  ["異常はありませんが、一部列車は運休しています。"],
  ["現在、通常の運転を行っておりません。"],
  ["15分以上の遅延はありませんが、一部列車に遅れが出ています。"],
  ["終電の発車が遅れています。"],
  ["直通運転を中止しています。"],
  ["一部列車に遅れが出ています。", "平常運転"],
  ["Trains are not running normally due to delays."],
  ["車両点検を行っています。"]
])("遅れや運休を平常と判定しない: %s", (text, status) => {
  assert.equal(stateOf(text, status), "alert");
});

test.each([
  ["平常どおり運転しています。"],
  ["平常運転"],
  ["現在、15分以上の遅延はありません。"],
  ["遅延や運休はありません。"],
  ["ダイヤの乱れは解消し、平常運転を行っています。"],
  ["No delays."]
])("問題が無いことを伝える文は平常と判定する: %s", (text) => {
  assert.equal(stateOf(text), "normal");
});

test("同時に呼ばれてもODPTへの取得は1回にまとめ、失敗後は取り直せる", async () => {
  let informationRequests = 0;
  let isDown = true;
  const client = createOdptTrainInformationClient({
    token: "token",
    now: () => NOW,
    fetchImpl: async (url) => {
      if (String(url).includes("TrainInformation")) {
        informationRequests++;
        if (isDown) return { ok: false, status: 503 };
      }
      return { ok: true, json: async () => [] };
    }
  });
  const callTogether = () =>
    Promise.allSettled(Array.from({ length: 10 }, () => client.getTrainInformation()));

  const failed = await callTogether();
  assert.ok(failed.every((result) => result.status === "rejected"));
  assert.equal(informationRequests, 1);

  isDown = false;
  const succeeded = await callTogether();
  assert.ok(succeeded.every((result) => result.status === "fulfilled"));
  assert.equal(informationRequests, 2);
});
