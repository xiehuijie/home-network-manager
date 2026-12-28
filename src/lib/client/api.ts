/**
 * 统一的前端 JSON API 请求封装：
 * 自动解析 JSON 并在 HTTP 非 2xx 或 `{ ok: false }` 时抛出带有服务端中文错误消息的 Error。
 */

export async function apiFetch<T extends { ok?: boolean; error?: string } = { ok?: boolean }>(
  input: string | URL,
  init?: RequestInit & { fallbackError?: string },
): Promise<T> {
  const { fallbackError = "请求失败", headers, ...rest } = init ?? {};
  const mergedHeaders = new Headers(headers);
  if (rest.body && typeof rest.body === "string" && !mergedHeaders.has("Content-Type")) {
    mergedHeaders.set("Content-Type", "application/json");
  }

  const res = await fetch(input, {
    ...rest,
    headers: mergedHeaders,
  });

  const data = (await res.json().catch(() => null)) as T | null;
  if (!res.ok || !data || data.ok === false) {
    throw new Error(data?.error || `${fallbackError} (HTTP ${res.status})`);
  }
  return data;
}
