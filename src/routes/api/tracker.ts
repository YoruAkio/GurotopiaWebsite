import { createFileRoute } from "@tanstack/react-router";
import { fetchTrackerData } from "@/lib/linear";
import {
  createRateLimiter,
  getClientIp,
  rateLimitHeaders,
} from "@/lib/rate-limit";

const EDGE_CACHE_SECONDS = 300;
const EDGE_STALE_SECONDS = 60;

const readLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 });
const refreshLimiter = createRateLimiter({ limit: 2, windowMs: 60_000 });

function getEdgeCache(): Cache | undefined {
  if (typeof caches === "undefined") return undefined;
  return (caches as unknown as { default?: Cache }).default;
}

export const Route = createFileRoute("/api/tracker")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const forceRefresh = url.searchParams.get("refresh") === "1";
        const ip = getClientIp(request);

        const readResult = readLimiter.check(ip);
        if (!readResult.allowed) {
          return Response.json(
            {
              error: "Rate limit exceeded. Please wait before refreshing again.",
              retryAfterSeconds: readResult.retryAfterSeconds,
            },
            {
              status: 429,
              headers: {
                "Cache-Control": "no-store",
                ...rateLimitHeaders(readResult),
              },
            },
          );
        }

        let activeLimitResult = readResult;
        if (forceRefresh) {
          const refreshResult = refreshLimiter.check(ip);
          if (!refreshResult.allowed) {
            return Response.json(
              {
                error: "Rate limit exceeded. Please wait before refreshing again.",
                retryAfterSeconds: refreshResult.retryAfterSeconds,
              },
              {
                status: 429,
                headers: {
                  "Cache-Control": "no-store",
                  ...rateLimitHeaders(refreshResult),
                },
              },
            );
          }
          activeLimitResult = refreshResult;
        }

        const edgeCache = getEdgeCache();
        const cacheKey = new Request(
          new URL("/api/tracker", url.origin).toString(),
          { method: "GET" },
        );

        if (!forceRefresh && edgeCache) {
          try {
            const cachedResponse = await edgeCache.match(cacheKey);
            if (cachedResponse) {
              const headers = new Headers(cachedResponse.headers);
              for (const [key, value] of Object.entries(
                rateLimitHeaders(activeLimitResult),
              )) {
                headers.set(key, value);
              }
              return new Response(cachedResponse.body, {
                status: cachedResponse.status,
                headers,
              });
            }
          } catch {
            // Edge cache unavailable in this runtime; fall through to origin fetch.
          }
        }

        const data = await fetchTrackerData({ forceRefresh });
        const cacheControl =
          data.mode === "error" || forceRefresh
            ? "no-store"
            : `public, max-age=${EDGE_CACHE_SECONDS}, s-maxage=${EDGE_CACHE_SECONDS}, stale-while-revalidate=${EDGE_STALE_SECONDS}`;

        const response = Response.json(data, {
          headers: {
            "Cache-Control": cacheControl,
            ...rateLimitHeaders(activeLimitResult),
          },
        });

        if (data.mode === "live" && edgeCache) {
          try {
            const toCache = Response.json(
              { ...data, cached: true },
              {
                status: 200,
                headers: {
                  "Cache-Control": `public, max-age=${EDGE_CACHE_SECONDS}, s-maxage=${EDGE_CACHE_SECONDS}`,
                },
              },
            );
            await edgeCache.put(cacheKey, toCache);
          } catch {
            // Ignore edge cache write failures outside Cloudflare Workers.
          }
        }

        return response;
      },
    },
  },
});
