import { createFileRoute } from "@tanstack/react-router";
import { fetchTrackerData } from "@/lib/linear";

export const Route = createFileRoute("/api/tracker")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const forceRefresh = url.searchParams.get("refresh") === "1";
        const data = await fetchTrackerData({ forceRefresh });
        return Response.json(data, {
          headers: {
            "Cache-Control": forceRefresh
              ? "no-store"
              : "public, max-age=15, stale-while-revalidate=30",
          },
        });
      },
    },
  },
});
