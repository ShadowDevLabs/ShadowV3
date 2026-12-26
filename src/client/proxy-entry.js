// Entry for public/dist/shadow-proxy.js (see scripts/build.mjs).
//
// Needs scramjet.js and controller.api.js loaded first as classic scripts; the imports below are stubs for their globals.
import { Controller, ManagedPlugin } from "@mercuryworkshop/scramjet-controller";
import { Sapphire, onInitPre, onInitPost } from "@x8r/sapphire";
import { installElementAliases } from "./element-aliases.js";

/**
 * One per tab frame. Hooks for tabs.js:
 *   - onDocument(ctx): each document in the frame once initialised
 *   - getUserAgent(): user-agent override
 *   - onNavigationResponse(...): raw navigation response before rewriting. Return true if a download took it (frame gets a 204)
 *   - onResponse(...): every response after rewriting; `headers` is live
 *   - answerRequest(client, url, init): a Response to answer a request with, or null to send it as usual
 *   - bodyPrefix({url, destination}): text to put before a rewritten script's body, or null
 *   - requestFilter(props): may rewrite props.url / props.init (headers, body) before a request goes out
 */
export class ShadowPlugin extends ManagedPlugin {
  constructor(handlers = {}) {
    super("shadow", []);
    this.handlers = handlers;
  }

  install(frame) {
    super.install(frame);
    installElementAliases(this, frame);

    this.tap(frame.hooks.init.post, (ctx) => {
      if (!ctx?.window) return;
      try {
        this.handlers.onDocument?.(ctx);
      } catch (e) {
        console.error("[shadow] document hook failed", e);
      }
    });

    // Chromium bug: view transitions crash YouTube, so finish them at once.
    // https://github.com/MercuryWorkshop/scramjet/issues/222
    this.tap(frame.hooks.init.post, (ctx) => {
      const client = ctx?.client;
      client?.Proxy("Document.prototype.startViewTransition", {
        apply(call) {
          call.call()?.skipTransition(); // call() also hands the page its ViewTransition
        },
      });
      // (A pushState/replaceState(state, "", undefined) -> "/undefined" workaround lived here; Scramjet 3
      // treats a missing URL as the IDL default null, which keeps the document's URL.)
    });

    // Public CDNs the browser may be able to reach itself (handlers.directFetch decides): fetched
    // there, so big downloads don't run through the server. Scramjet
    // still rewrites and serves the response as if it had come through the proxy.
    this.tap(frame.hooks.fetch.request, async (ctx, props) => {
      const direct = this.handlers.directFetch;
      if (!direct || props.earlyResponse) return;
      const method = (props.init?.method ?? "GET").toUpperCase();
      if (method !== "GET" && method !== "HEAD") return;
      try {
        const response = await direct(String(props.url), method, props.init?.headers ?? []);
        if (response) props.earlyResponse = response;
      } catch {}
    });

    this.tap(frame.hooks.fetch.request, (_ctx, props) => {
      const ua = this.handlers.getUserAgent?.();
      if (!ua || !props?.init) return;
      const headers = (props.init.headers ??= []);
      const existing = headers.find(([name]) => name.toLowerCase() === "user-agent");
      if (existing) existing[1] = ua;
      else headers.push(["user-agent", ua]);
    });

    // Last word on what leaves (fingerprint shield: the profile's headers, real values scrubbed).
    // After the user-agent tap, before a handler answers a request itself.
    this.tap(frame.hooks.fetch.request, async (_ctx, props) => {
      const filter = this.handlers.requestFilter;
      if (!filter || !props?.init || props.earlyResponse) return;
      try {
        await filter(props);
      } catch (e) {
        console.warn("[shadow] request filter failed", e);
      }
    });

        // Requests a handler answers itself (the private account-consent tab's callback, tabs.js).
    // After the user-agent tap, so a handler's own headers win. ctx.client sends with the page's cookies.
    this.tap(frame.hooks.fetch.request, async (ctx, props) => {
      const handler = this.handlers.answerRequest;
      if (!handler || props.earlyResponse || !ctx?.client) return;
      try {
        const response = await handler(ctx.client, props.url, props.init);
        if (response) props.earlyResponse = response;
      } catch (e) {
        console.warn("[shadow] request hook failed", e);
      }
    });

    this.tap(frame.hooks.fetch.preresponse, (ctx, props) => {
      const handler = this.handlers.onNavigationResponse;
      const response = props?.response;
      const destination = ctx?.parsed?.destination;
      if (!handler || !response?.body) return;
      if (destination !== "document" && destination !== "iframe") return;
      if (response.status < 200 || response.status >= 300) return;
      let taken = false;
      try {
        taken = handler({
          url: String(ctx.parsed.url),
          destination,
          status: response.status,
          headers: response.rawHeaders ?? [...response.headers],
          body: response.body,
        });
      } catch (e) {
        console.error("[shadow] navigation hook failed", e);
      }
      if (!taken) return;
      // Same shape as a BareResponse: a Response plus the raw header list.
      const empty = new Response(null, { status: 204, statusText: "No Content" });
      empty.rawHeaders = [];
      props.response = empty;
    });

    // Text to put at the top of a rewritten response (handlers.bodyPrefix decides; workers only use).
    this.tap(frame.hooks.fetch.response, (ctx, props) => {
      const handler = this.handlers.bodyPrefix;
      const response = props?.response;
      if (!handler || typeof response?.body !== "string") return;
      try {
        const prefix = handler({ url: String(ctx.parsed.url), destination: ctx.parsed.destination });
        if (!prefix) return;
        response.body = prefix + response.body;
        response.headers?.delete?.("content-length");
      } catch (e) {
        console.error("[shadow] body hook failed", e);
      }
    });

    this.tap(frame.hooks.fetch.response, (ctx, props) => {
      const handler = this.handlers.onResponse;
      if (!handler || !props?.response?.headers) return;
      try {
        handler({
          url: String(ctx.parsed.url),
          destination: ctx.parsed.destination,
          status: props.response.status,
          headers: props.response.headers,
        });
      } catch (e) {
        console.error("[shadow] response hook failed", e);
      }
    });
  }
}

/**
 * Sapphire's document hooks for a frame that isn't Scramjet's (a STomp tab, tabs.js): content
 * scripts, webNavigation, extension shortcuts and context menus. `init` is { window, isTopLevel,
 * client: { url } }; `pre` before the page's hooks are in, `post` before its first script.
 */
export function sapphireDocumentHooks(sapphire, tabId) {
  const info = { kind: "tab", tabId, ownHistory: true }; // STomp keeps the frame's history
  return {
    pre: (init) => onInitPre(sapphire, info, init),
    post: (init) => onInitPost(sapphire, info, init),
  };
}

export { Controller, Sapphire };
