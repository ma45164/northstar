import { randomBytes, timingSafeEqual } from "node:crypto";

const PROXY_TOKEN_KEY = "__northstarNetworkProxyToken";
type ProxyTokenGlobal = typeof globalThis & {
  [PROXY_TOKEN_KEY]?: string;
};

const proxyTokenGlobal = globalThis as ProxyTokenGlobal;

export function getNetworkProxyToken(): string {
  return proxyTokenGlobal[PROXY_TOKEN_KEY] ??= randomBytes(32).toString("base64url");
}

export function isTrustedNetworkProxyRequest(request: Pick<Request, "headers">): boolean {
  const providedToken = request.headers.get("x-northstar-proxy-token");
  if (!providedToken) return false;
  const providedBytes = Buffer.from(providedToken);
  const expectedBytes = Buffer.from(getNetworkProxyToken());
  return providedBytes.length === expectedBytes.length &&
    timingSafeEqual(providedBytes, expectedBytes);
}

export function isSecureNetworkRequest(
  request: Pick<Request, "headers" | "url">,
): boolean {
  try {
    if (new URL(request.url).protocol === "https:") return true;
  } catch {
    return false;
  }
  return isTrustedNetworkProxyRequest(request) &&
    request.headers.get("x-forwarded-proto")?.toLowerCase() === "https";
}

export function isSameOriginMutationRequest(
  request: Pick<Request, "headers" | "url">,
): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;

  try {
    const requestUrl = new URL(request.url);
    const requestHost = request.headers.get("host");
    const requestOrigin = isTrustedNetworkProxyRequest(request)
      ? new URL(
        `${request.headers.get("x-forwarded-proto")}://${request.headers.get("x-forwarded-host")}`,
      ).origin
      : requestHost
        ? new URL(`${requestUrl.protocol}//${requestHost}`).origin
        : requestUrl.origin;
    return new URL(origin).origin === requestOrigin;
  } catch {
    return false;
  }
}
