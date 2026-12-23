import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  AppStoreServerAPIClient,
  Environment,
} from "@apple/app-store-server-library";
import { and, eq, inArray } from "drizzle-orm";
import { subscriptions, users } from "../src/lib/db/schema";
import {
  STORE_APP_ID,
  STORE_PRODUCTS,
} from "../src/lib/store-billing/products";

type Row = {
  userId: string;
  provider: string | null;
  original: string | null;
  token: string | null;
  product: string | null;
};

function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error("Missing import configuration");
  return value;
}

async function transaction(id: string) {
  const api = new AppStoreServerAPIClient(
    readFileSync(required("APPLE_IAP_KEY_PATH"), "utf8"),
    required("APPLE_IAP_KEY_ID"),
    required("APPLE_IAP_ISSUER_ID"),
    STORE_APP_ID,
    Environment.PRODUCTION,
  );
  return (await api.getTransactionInfo(id)).signedTransactionInfo;
}

export async function importReceipts(
  rows: Row[],
  apply = false,
  lookup = transaction,
) {
  const counts = { eligible: 0, sent: 0, skipped: 0, failed: 0 };
  for (const row of rows) {
    const ios = row.provider === "apple";
    const platform = ios ? "ios" : "android";
    const id = ios ? row.original : row.token;
    if (
      !id ||
      !STORE_PRODUCTS.some(
        (p) => p.platform === platform && p.productId === row.product,
      )
    ) {
      counts.skipped++;
      continue;
    }
    counts.eligible++;
    if (!apply) continue;
    try {
      const key = required(
        ios
          ? "REVENUECAT_TIMETRACK_IOS_KEY"
          : "REVENUECAT_TIMETRACK_ANDROID_KEY",
      );
      const token = ios ? await lookup(id) : id;
      if (!token) throw new Error("Missing receipt");
      const response = await fetch("https://api.revenuecat.com/v1/receipts", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        headers: {
          "Content-Type": "application/json",
          "X-Platform": platform,
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          app_user_id: row.userId,
          product_id: row.product,
          fetch_token: token,
        }),
      });
      if (!response.ok) throw new Error("Import failed");
      counts.sent++;
    } catch {
      counts.failed++;
    }
  }
  return counts;
}
async function main() {
  const { db } = await import("../src/lib/db");
  const rows = await db
    .select({
      userId: subscriptions.userId,
      provider: subscriptions.storeProvider,
      original: subscriptions.storeOriginalTransactionId,
      token: subscriptions.storePurchaseToken,
      product: subscriptions.storeProductId,
    })
    .from(subscriptions)
    .innerJoin(users, eq(users.id, subscriptions.userId))
    .where(
      and(
        eq(users.brand, "timetrack"),
        eq(subscriptions.storeEnvironment, "Production"),
        inArray(subscriptions.storeProvider, ["apple", "google"]),
      ),
    );
  const apply = process.argv.length === 3 && process.argv[2] === "--apply";
  const counts = await importReceipts(rows, apply);
  console.log({ apply, ...counts });
  if (counts.failed || counts.skipped) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    console.error("RevenueCat import failed");
    process.exitCode = 1;
  });
