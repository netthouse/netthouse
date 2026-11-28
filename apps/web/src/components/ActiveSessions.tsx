"use client";

import { useEffect, useState } from "react";
import { getDictionary, type Locale } from "@/i18n/dictionaries";

type Activity = {
  browserName: string | null;
  browserVersion: string | null;
  deviceType: string | null;
  city: string | null;
  country: string | null;
};

type ActiveSession = {
  id: string;
  createdAt: number;
  lastActiveAt: number;
  current: boolean;
  latestActivity: Activity | null;
};

function formatDate(timestamp: number, locale: Locale) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "—";
  return new Date(timestamp).toLocaleString(locale === "ru" ? "ru-RU" : "en-US");
}

export default function ActiveSessions({ locale }: { locale: Locale }) {
  const text = getDictionary(locale).pages.settings;
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const otherSessions = sessions.filter((session) => !session.current);

  const loadSessions = async (): Promise<boolean> => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/settings/security/sessions", {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Request failed");
      const data = (await response.json()) as { sessions: ActiveSession[] };
      setSessions(data.sessions);
      return true;
    } catch {
      setError(text.sessionLoadError);
      return false;
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSessions();
  }, []);

  const revoke = async (payload: { sessionId?: string; endOtherSessions?: boolean }, actionId: string) => {
    setBusyAction(actionId);
    setError(null);
    let actionFailed = false;
    try {
      const response = await fetch("/api/settings/security/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error("Request failed");
    } catch {
      actionFailed = true;
    }
    const refreshed = await loadSessions();
    if (actionFailed && refreshed) setError(text.sessionActionError);
    setBusyAction(null);
  };

  const endSession = (session: ActiveSession) => {
    if (session.current || !window.confirm(text.confirmEndSession)) return;
    void revoke({ sessionId: session.id }, session.id);
  };

  const endOtherSessions = () => {
    if (!otherSessions.length || !window.confirm(text.confirmEndOtherSessions)) return;
    void revoke({ endOtherSessions: true }, "all");
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold">{text.activeSessionsTitle}</h2>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-600">
            {text.activeSessionsDescription}
          </p>
        </div>
        {otherSessions.length > 0 && (
          <button
            type="button"
            onClick={endOtherSessions}
            disabled={busyAction !== null}
            className="inline-flex min-h-11 w-full shrink-0 items-center justify-center rounded-lg border border-red-300 px-3 text-sm font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
          >
            {busyAction === "all" ? text.endingOtherSessions : text.endOtherSessions}
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="mt-4 flex flex-col gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 sm:flex-row sm:items-center sm:justify-between">
          <span>{error}</span>
          {loading && <span className="sr-only">{text.sessionLoading}</span>}
          {!loading && (
            <button
              type="button"
              onClick={() => void loadSessions()}
              className="min-h-10 self-start rounded-md border border-red-300 px-3 font-medium hover:bg-red-100 sm:self-auto"
            >
              {text.sessionRetry}
            </button>
          )}
        </div>
      )}

      {loading ? (
        <p className="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-500" aria-live="polite">
          {text.sessionLoading}
        </p>
      ) : sessions.length === 0 ? (
        <p className="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-500">
          {text.noActiveSessions}
        </p>
      ) : (
        <div className="mt-4 space-y-3">
          {sessions.map((session) => {
            const activity = session.latestActivity;
            const browser = [activity?.browserName, activity?.browserVersion].filter(Boolean).join(" ");
            const device = [browser || text.sessionDeviceUnavailable, activity?.deviceType]
              .filter(Boolean)
              .join(" · ");
            const location = [activity?.city, activity?.country].filter(Boolean).join(", ");

            return (
              <article
                key={session.id}
                className="flex flex-col gap-3 rounded-lg border border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-medium text-slate-900">{device}</h3>
                    {session.current && (
                      <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">
                        {text.currentBadge}
                      </span>
                    )}
                  </div>
                  {location && <p className="mt-1 text-sm text-slate-500">{location}</p>}
                  <dl className="mt-2 flex flex-col gap-x-5 gap-y-1 text-xs text-slate-500 sm:flex-row sm:flex-wrap">
                    <div>
                      <dt className="inline font-medium">{text.sessionStarted}: </dt>
                      <dd className="inline">{formatDate(session.createdAt, locale)}</dd>
                    </div>
                    <div>
                      <dt className="inline font-medium">{text.sessionLastActive}: </dt>
                      <dd className="inline">{formatDate(session.lastActiveAt, locale)}</dd>
                    </div>
                  </dl>
                </div>

                {!session.current && (
                  <button
                    type="button"
                    onClick={() => endSession(session)}
                    disabled={busyAction !== null}
                    className="inline-flex min-h-11 w-full shrink-0 items-center justify-center rounded-lg border border-slate-300 px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                  >
                    {busyAction === session.id ? text.endingSession : text.endSession}
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
