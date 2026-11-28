import { auth, clerkClient } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

async function getActiveSessions(userId: string) {
  const clerk = await clerkClient();
  const sessions = [];
  let offset = 0;
  let totalCount = 0;

  do {
    const page = await clerk.sessions.getSessionList({
      userId,
      status: "active",
      limit: 500,
      offset,
    });
    sessions.push(...page.data);
    totalCount = page.totalCount;

    if (page.data.length === 0) break;
    offset += page.data.length;
  } while (offset < totalCount);

  return { clerk, sessions };
}

function unauthenticated() {
  return NextResponse.json(
    { error: "Not signed in" },
    { status: 401, headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function GET() {
  const { userId, sessionId } = await auth();
  if (!userId || !sessionId) return unauthenticated();

  try {
    const { sessions } = await getActiveSessions(userId);
    return NextResponse.json(
      {
        sessions: sessions.map((session) => ({
          id: session.id,
          createdAt: session.createdAt,
          lastActiveAt: session.lastActiveAt,
          current: session.id === sessionId,
          latestActivity: session.latestActivity
            ? {
                browserName: session.latestActivity.browserName ?? null,
                browserVersion: session.latestActivity.browserVersion ?? null,
                deviceType: session.latestActivity.deviceType ?? null,
                city: session.latestActivity.city ?? null,
                country: session.latestActivity.country ?? null,
              }
            : null,
        })),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Could not load sessions" },
      { status: 502, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}

export async function POST(request: Request) {
  const { userId, sessionId: currentSessionId } = await auth();
  if (!userId || !currentSessionId) return unauthenticated();

  const body = (await request.json().catch(() => null)) as
    | { sessionId?: unknown; endOtherSessions?: unknown }
    | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { error: "Invalid request" },
      { status: 400, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  try {
    const { clerk, sessions } = await getActiveSessions(userId);

    if (body.endOtherSessions === true) {
      const otherSessions = sessions.filter((session) => session.id !== currentSessionId);
      for (const session of otherSessions) {
        await clerk.sessions.revokeSession(session.id);
      }
      return NextResponse.json(
        { revokedCount: otherSessions.length },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const targetSessionId = body.sessionId;
    if (typeof targetSessionId !== "string" || targetSessionId.length > 255) {
      return NextResponse.json(
        { error: "Invalid session ID" },
        { status: 400, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    if (targetSessionId === currentSessionId) {
      return NextResponse.json(
        { error: "The current session cannot be revoked here" },
        { status: 400, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const target = sessions.find((session) => session.id === targetSessionId);
    if (!target) {
      return NextResponse.json(
        { error: "Active session not found" },
        { status: 404, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    await clerk.sessions.revokeSession(target.id);
    return NextResponse.json(
      { revokedCount: 1 },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Could not revoke session" },
      { status: 502, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
