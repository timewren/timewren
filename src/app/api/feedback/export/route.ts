/**
 * Nye fejlrapporter og idéer som rene tekniske felter, til automatiseringen
 * der opretter opgaver. Egen hemmelighed; uden `FEEDBACK_EXPORT_SECRET` findes
 * ruten ikke (selvhost).
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { feedbackSubmissions } from "@/lib/db/schema";
import {
  type FeedbackIssue,
  toFeedbackIssue,
} from "@/lib/feedback/issue-export";
import { captureRouteError } from "@/lib/utils/sentry";

export const dynamic = "force-dynamic";

const LIMIT = 100;

const digest = (value: string) => createHash("sha256").update(value).digest();

export async function GET(request: Request): Promise<Response> {
  const secret = process.env.FEEDBACK_EXPORT_SECRET;
  if (!secret) return new NextResponse(null, { status: 404 });
  const given = request.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(given), digest(`Bearer ${secret}`))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const rows = await db
      .select({
        id: feedbackSubmissions.id,
        type: feedbackSubmissions.type,
        createdAt: feedbackSubmissions.createdAt,
        context: feedbackSubmissions.context,
      })
      .from(feedbackSubmissions)
      .where(
        and(
          eq(feedbackSubmissions.status, "new"),
          inArray(feedbackSubmissions.type, ["bug", "feature"]),
        ),
      )
      .orderBy(desc(feedbackSubmissions.createdAt))
      .limit(LIMIT);
    const reports: FeedbackIssue[] = [];
    for (const row of rows) {
      const issue = toFeedbackIssue(row);
      if (issue) reports.push(issue);
    }
    return NextResponse.json({ reports });
  } catch (error) {
    captureRouteError(error, { route: "/api/feedback/export" });
    return NextResponse.json(
      { error: "Could not read the reports" },
      { status: 500 },
    );
  }
}
