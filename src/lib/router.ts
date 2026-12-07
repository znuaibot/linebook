import { useSyncExternalStore } from "react";

const subscribe = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};

/** Current hash path, e.g. "/auth". Three pages don't need react-router. */
export const usePath = () => useSyncExternalStore(subscribe, () => window.location.hash.slice(1) || "/");

export function navigate(path: string, opts?: { replace?: boolean }) {
  if (opts?.replace) window.location.replace(`#${path}`);
  else window.location.hash = path;
}

export const useNavigate = () => navigate;
