// MCP server exposing the notes app operations:
//   register, login, logout, list_accounts, read_note, write_note,
//   subscribe_info
//
// Auth model: Session Handle isolation.
//   - login/register store the real access_token server-side in
//     public.mcp_sessions and return only a short random `account_handle`
//     (e.g. "account_01") to the agent.
//   - Subsequent tool calls take `account_handle` as a parameter; the
//     edge function looks up the real token (refreshing if needed) and
//     uses it to talk to Supabase under RLS.
//   - The agent never sees the real JWT.
//
// Push / subscribe:
//   - GET /subscribe?handles=account_01,account_02 opens a long-lived
//     SSE stream. The server resolves the handles to user_ids and uses
//     Supabase Realtime (postgres_changes on public.notes) to push an
//     SSE event every time one of those notes changes.
//   - Edge functions have a runtime cap (~150s on Supabase), so the
//     client (agent) should reconnect on close — standard EventSource
//     does this automatically.

import { Hono, type Context } from "hono";
import { McpServer, StreamableHttpTransport } from "mcp-lite";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ??
  Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, mcp-session-id, mcp-protocol-version",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS, DELETE",
  "Access-Control-Expose-Headers": "mcp-session-id",
};

// Service-role admin client — used for the mcp_sessions table and for
// the realtime subscription on the SSE endpoint.
const adminClient = () =>
  createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

// Per-user client that talks to Supabase under that user's RLS.
const userClient = (accessToken?: string) =>
  createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: accessToken
      ? { headers: { Authorization: `Bearer ${accessToken}` } }
      : {},
  });

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });
const json = (obj: unknown) =>
  text(typeof obj === "string" ? obj : JSON.stringify(obj, null, 2));

async function allocateHandle(admin: SupabaseClient): Promise<string> {
  const { data } = await admin
    .from("mcp_sessions")
    .select("handle")
    .like("handle", "account_%");
  const used = new Set((data ?? []).map((r: { handle: string }) => r.handle));
  for (let i = 1; i < 10000; i++) {
    const h = `account_${String(i).padStart(2, "0")}`;
    if (!used.has(h)) return h;
  }
  return `account_${crypto.randomUUID().slice(0, 8)}`;
}

async function saveSession(args: {
  userId: string;
  email?: string | null;
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: number | null;
}): Promise<string> {
  const admin = adminClient();
  const { data: existing } = await admin
    .from("mcp_sessions")
    .select("handle")
    .eq("user_id", args.userId)
    .maybeSingle();

  const handle = existing?.handle ?? (await allocateHandle(admin));
  await admin.from("mcp_sessions").upsert({
    handle,
    user_id: args.userId,
    email: args.email ?? null,
    access_token: args.accessToken,
    refresh_token: args.refreshToken ?? null,
    expires_at: args.expiresAt
      ? new Date(args.expiresAt * 1000).toISOString()
      : null,
  });
  return handle;
}

async function resolveHandle(
  handle: string,
): Promise<
  | { ok: true; accessToken: string; userId: string }
  | { ok: false; error: string }
> {
  if (!handle) return { ok: false, error: "Missing account_handle" };
  const admin = adminClient();
  const { data: row, error } = await admin
    .from("mcp_sessions")
    .select("user_id, access_token, refresh_token, expires_at")
    .eq("handle", handle)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!row) return { ok: false, error: `Unknown account_handle: ${handle}` };

  const expiresAtMs = row.expires_at ? new Date(row.expires_at).getTime() : 0;
  const expired = expiresAtMs && expiresAtMs - Date.now() < 30_000;

  if (!expired) {
    return { ok: true, accessToken: row.access_token, userId: row.user_id };
  }
  if (!row.refresh_token) {
    return { ok: false, error: "Session expired and no refresh token" };
  }
  const sb = userClient();
  const { data, error: refreshErr } = await sb.auth.refreshSession({
    refresh_token: row.refresh_token,
  });
  if (refreshErr || !data.session) {
    return { ok: false, error: refreshErr?.message ?? "Refresh failed" };
  }
  await admin.from("mcp_sessions").update({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    expires_at: data.session.expires_at
      ? new Date(data.session.expires_at * 1000).toISOString()
      : null,
  }).eq("handle", handle);
  return {
    ok: true,
    accessToken: data.session.access_token,
    userId: row.user_id,
  };
}

function createMcpServer() {
  const server = new McpServer({
    name: "linebook-notes",
    version: "2.1.0",
  });

  server.tool("register", {
    description:
      "Register a new account with email and password. Returns an `account_handle` (e.g. \"account_01\") used to identify this account in subsequent tool calls. The real auth token is stored server-side and never exposed to the agent.",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string" },
        password: { type: "string" },
      },
      required: ["email", "password"],
    },
    handler: async ({ email, password }: { email: string; password: string }) => {
      const sb = userClient();
      const { data, error } = await sb.auth.signUp({ email, password });
      if (error) return json({ ok: false, error: error.message });
      if (!data.session || !data.user) {
        return json({
          ok: true,
          account_handle: null,
          note: "Account created; email confirmation required before login.",
        });
      }
      const handle = await saveSession({
        userId: data.user.id,
        email: data.user.email,
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
        expiresAt: data.session.expires_at,
      });
      return json({ ok: true, account_handle: handle });
    },
  });

  server.tool("login", {
    description:
      "Log in with email and password. Returns an `account_handle` used for subsequent calls. The real access token is kept server-side. Call login multiple times with different credentials to manage multiple accounts in parallel.",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string" },
        password: { type: "string" },
      },
      required: ["email", "password"],
    },
    handler: async ({ email, password }: { email: string; password: string }) => {
      const sb = userClient();
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error || !data.session || !data.user) {
        return json({ ok: false, error: error?.message ?? "Login failed" });
      }
      const handle = await saveSession({
        userId: data.user.id,
        email: data.user.email,
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
        expiresAt: data.session.expires_at,
      });
      return json({ ok: true, account_handle: handle, email: data.user.email });
    },
  });

  server.tool("list_accounts", {
    description:
      "List all currently logged-in account handles managed by this MCP server, with their emails.",
    inputSchema: { type: "object", properties: {}, required: [] },
    handler: async () => {
      const admin = adminClient();
      const { data, error } = await admin
        .from("mcp_sessions")
        .select("handle, email, updated_at")
        .order("handle");
      if (error) return json({ ok: false, error: error.message });
      return json({ ok: true, accounts: data ?? [] });
    },
  });

  server.tool("logout", {
    description:
      "Log out the account identified by `account_handle`. Invalidates the stored session and removes the handle.",
    inputSchema: {
      type: "object",
      properties: { account_handle: { type: "string" } },
      required: ["account_handle"],
    },
    handler: async ({ account_handle }: { account_handle: string }) => {
      const resolved = await resolveHandle(account_handle);
      const admin = adminClient();
      if (resolved.ok) {
        const sb = userClient(resolved.accessToken);
        await sb.auth.signOut().catch(() => {});
      }
      await admin.from("mcp_sessions").delete().eq("handle", account_handle);
      return json({ ok: true });
    },
  });

  server.tool("read_note", {
    description:
      "Read the note content for the account identified by `account_handle`.",
    inputSchema: {
      type: "object",
      properties: { account_handle: { type: "string" } },
      required: ["account_handle"],
    },
    handler: async ({ account_handle }: { account_handle: string }) => {
      const resolved = await resolveHandle(account_handle);
      if (!resolved.ok) return json({ ok: false, error: resolved.error });
      const sb = userClient(resolved.accessToken);
      const { data, error } = await sb
        .from("notes")
        .select("content, updated_at, updated_by_device")
        .eq("user_id", resolved.userId)
        .maybeSingle();
      if (error) return json({ ok: false, error: error.message });
      return json({
        ok: true,
        content: data?.content ?? "",
        updated_at: data?.updated_at ?? null,
        updated_by_device: data?.updated_by_device ?? null,
      });
    },
  });

  server.tool("write_note", {
    description:
      "Overwrite the note for the account identified by `account_handle`. Creates the note row if missing.",
    inputSchema: {
      type: "object",
      properties: {
        account_handle: { type: "string" },
        content: { type: "string" },
        device: { type: "string" },
      },
      required: ["account_handle", "content"],
    },
    handler: async (
      { account_handle, content, device }: {
        account_handle: string;
        content: string;
        device?: string;
      },
    ) => {
      const resolved = await resolveHandle(account_handle);
      if (!resolved.ok) return json({ ok: false, error: resolved.error });
      const sb = userClient(resolved.accessToken);
      const user_id = resolved.userId;
      const updated_by_device = device ?? "mcp";

      const { data: existing } = await sb
        .from("notes")
        .select("id")
        .eq("user_id", user_id)
        .maybeSingle();

      if (existing) {
        const { error } = await sb
          .from("notes")
          .update({ content, updated_by_device })
          .eq("user_id", user_id);
        if (error) return json({ ok: false, error: error.message });
      } else {
        const { error } = await sb
          .from("notes")
          .insert({ user_id, content, updated_by_device });
        if (error) return json({ ok: false, error: error.message });
      }
      return json({ ok: true });
    },
  });

  server.tool("subscribe_info", {
    description:
      "Returns the SSE URL the agent should open (e.g. via EventSource) to receive continuous note-update events for the given account handles. Each pushed event is a JSON message: { type: 'note_updated', account_handle, content, updated_at, updated_by_device }. EventSource will auto-reconnect when the edge runtime recycles the stream.",
    inputSchema: {
      type: "object",
      properties: {
        account_handles: {
          type: "array",
          items: { type: "string" },
          description: "Handles to subscribe to.",
        },
      },
      required: ["account_handles"],
    },
    handler: async ({ account_handles }: { account_handles: string[] }) => {
      const url =
        `${SUPABASE_URL}/functions/v1/mcp/subscribe?handles=${
          encodeURIComponent(account_handles.join(","))
        }`;
      return json({
        ok: true,
        sse_url: url,
        protocol: "text/event-stream",
        note:
          "Open with EventSource or `curl -N`. Each message is a JSON line in `data:`. Reconnect on close.",
      });
    },
  });

  return server;
}

const app = new Hono();

app.options("/*", (_c) => new Response(null, { headers: corsHeaders }));

// ---- SSE push endpoint ----
// GET /subscribe?handles=account_01,account_02
const subscribeHandler = async (c: Context) => {
  const handlesParam = c.req.query("handles") ?? "";
  const handles = handlesParam.split(",").map((s) => s.trim()).filter(Boolean);
  if (handles.length === 0) {
    return new Response("Missing ?handles=", {
      status: 400,
      headers: corsHeaders,
    });
  }

  // Resolve handles -> user_ids
  const admin = adminClient();
  const { data: rows, error } = await admin
    .from("mcp_sessions")
    .select("handle, user_id, email")
    .in("handle", handles);
  if (error) {
    return new Response(`error: ${error.message}`, {
      status: 500,
      headers: corsHeaders,
    });
  }
  const known = new Map(
    (rows ?? []).map((r) => [r.user_id as string, r as { handle: string; user_id: string; email: string | null }]),
  );
  const handleByUser = new Map(
    (rows ?? []).map((r) => [r.user_id as string, r.handle as string]),
  );

  if (known.size === 0) {
    return new Response("No valid handles", {
      status: 404,
      headers: corsHeaders,
    });
  }

  // Build a realtime client. We use service-role so the realtime
  // postgres_changes are not blocked by RLS for the subscriber.
  const realtime = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { params: { eventsPerSecond: 10 } },
  });

  const encoder = new TextEncoder();
  let heartbeat: number | undefined;
  let closed = false;

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(
              `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
            ),
          );
        } catch {
          /* stream closed */
        }
      };

      send("ready", {
        subscribed: Array.from(handleByUser.values()),
      });

      const channel = realtime
        .channel(`mcp-sub-${crypto.randomUUID()}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "notes" },
          (payload) => {
            const row =
              (payload.new ?? payload.old) as
                | { user_id?: string; content?: string; updated_at?: string; updated_by_device?: string | null }
                | undefined;
            if (!row?.user_id) return;
            const handle = handleByUser.get(row.user_id);
            if (!handle) return; // not subscribed
            send("note_updated", {
              type: "note_updated",
              event: payload.eventType,
              account_handle: handle,
              content: row.content ?? "",
              updated_at: row.updated_at ?? null,
              updated_by_device: row.updated_by_device ?? null,
            });
          },
        )
        .subscribe((status) => {
          send("status", { status });
        });

      // Heartbeat every 20s so intermediaries don't drop the connection.
      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ping\n\n`));
        } catch {
          /* noop */
        }
      }, 20_000) as unknown as number;

      // Tear down when client disconnects
      c.req.raw.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(heartbeat);
        realtime.removeChannel(channel).catch(() => {});
        try {
          controller.close();
        } catch {
          /* noop */
        }
      });
    },
    cancel() {
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
    },
  });

  return new Response(stream, {
    headers: {
      ...corsHeaders,
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
};

app.get("/subscribe", subscribeHandler);
app.get("/mcp/subscribe", subscribeHandler);

// ---- MCP JSON-RPC endpoint (everything else) ----
app.all("/*", async (c) => {
  const requestServer = createMcpServer();
  const requestTransport = new StreamableHttpTransport();
  const handler = requestTransport.bind(requestServer);
  const res = await handler(c.req.raw);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(corsHeaders)) headers.set(k, v);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
});

Deno.serve(app.fetch);
